/**
 * The `freeText: false` check (docs/spec/02-game-framework.md §7.2, 06 §9.7 rule 8, 08 T40): for a
 * package whose manifest declares that no player can put free text in front of another, every
 * string in each engine's option and action schemas must be closed, and each closed set the
 * schema can't list itself must be refused by the engine when the kit tries a value outside it.
 *
 * - A string passes only with an `enum`, a `const` or the SDK's closed-set mark
 *   (`closedSet`, `x-closed-set` in the JSON Schema). Its `pattern` or `maxLength` never counts.
 * - An array whose items are closed strings passes only when the array itself carries the mark,
 *   since closed letters strung together spell anything.
 * - Each mark is probed: a random value at a marked string (or a random composition of a marked
 *   array) in resolved options must make `resolveOptions` return an error, and in an action the
 *   engine's own `randomAction` produced must fail `actionSchema` or `validate`. A mark no option
 *   input or played action reaches fails too: an unprobed mark proves nothing.
 *
 * Composed values (letters placed on a board, the order of moves) and what records and `describe`
 * echo stay the author's promise (02 §7.2).
 */
import {
  isGameError,
  type AnyGameDefinition,
  type OptionsContext,
  type RandomSource,
} from "@your-move/sdk";
// The instance's one Zod, through the SDK, so the marks games register are the ones read here.
import { CLOSED_SET_KEYWORD, z } from "@your-move/sdk/schema";

import { seededRandom } from "./random.js";
import type { Combo } from "./report.js";

/** One step into a value: an object's property, or every item of an array. */
type Step = { readonly key: string } | { readonly items: true };
type Path = readonly Step[];

/** A marked place in a schema, and what a random value there looks like. */
interface Mark {
  readonly path: Path;
  /** A marked array: the values its items may take (empty when they're marked strings). */
  readonly composition?: { readonly values: readonly string[]; readonly max: number };
}

type JsonSchema = Readonly<Record<string, unknown>>;

/** Actions the kit tries per played combination, at most. */
const ACTION_STEPS = 60;
/** The longest random composition tried for a marked array. */
const MAX_COMPOSITION = 8;
/**
 * Keywords that can admit values the walk doesn't follow: the check fails closed on each, since
 * what it can't read it can't vouch for.
 */
const UNREAD_KEYWORDS = [
  "patternProperties",
  "dependentSchemas",
  "unevaluatedProperties",
  "unevaluatedItems",
  "if",
  "then",
  "else",
  "contains",
  "additionalItems",
] as const;

const isObject = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function show(path: Path): string {
  return path.map((step) => ("key" in step ? `.${step.key}` : "[]")).join("") || "(root)";
}

function typesOf(node: JsonSchema): readonly string[] {
  const type = node["type"];
  if (typeof type === "string") return [type];
  return Array.isArray(type)
    ? type.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/** The literal string values a node allows, if it is a closed list (`enum` or `const`). */
function listedValues(node: JsonSchema): string[] | null {
  if (typeof node["const"] === "string") return [node["const"]];
  if (Array.isArray(node["enum"])) {
    return node["enum"].filter((value): value is string => typeof value === "string");
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = node[key];
    if (!Array.isArray(options) || options.length === 0) continue;
    const values = options.map((option) => (isObject(option) ? listedValues(option) : null));
    if (values.every((value) => value !== null)) return values.flat();
  }
  return null;
}

const marked = (node: JsonSchema): boolean => node[CLOSED_SET_KEYWORD] === true;

/** Whether a node is a closed string: listed, or marked. */
function closedString(node: JsonSchema): boolean {
  if (listedValues(node) !== null) return true;
  return typesOf(node).includes("string") && marked(node);
}

/** Walks one JSON Schema: the open strings it finds, and the marks to probe. */
function walk(root: JsonSchema): { problems: string[]; marks: Mark[] } {
  const problems: string[] = [];
  const marks: Mark[] = [];
  const defs = isObject(root["$defs"]) ? root["$defs"] : {};
  const resolving = new Set<string>();

  const visit = (node: unknown, path: Path): void => {
    if (!isObject(node)) {
      // `true` (anything at all) carries strings too.
      if (node === true) problems.push(`${show(path)} accepts any value`);
      return;
    }
    if (typeof node["$ref"] === "string") {
      const ref = node["$ref"];
      if (resolving.has(ref)) return;
      const target = ref === "#" ? root : defs[ref.replace(/^#\/\$defs\//u, "")];
      if (target === undefined) {
        problems.push(`${show(path)} refers to ${ref}, which the schema doesn't define`);
        return;
      }
      resolving.add(ref);
      visit(target, path);
      resolving.delete(ref);
      return;
    }
    const combined = ["anyOf", "oneOf", "allOf"].flatMap((key) => {
      const value = node[key];
      return Array.isArray(value) ? (value as unknown[]) : [];
    });
    if (listedValues(node) !== null) return;
    for (const key of UNREAD_KEYWORDS) {
      if (node[key] !== undefined) problems.push(`${show(path)} uses ${key}, which isn't checked`);
    }
    // `{ not: {} }` accepts nothing (`z.never()`); any other `not` accepts what it doesn't name.
    const never = isObject(node["not"]) && Object.keys(node["not"]).length === 0;
    if (node["not"] !== undefined && !never) {
      problems.push(`${show(path)} uses not, which isn't checked`);
    }
    for (const option of combined) visit(option, path);
    const types = typesOf(node);
    if (types.length === 0 && combined.length === 0 && !never && node["not"] === undefined) {
      problems.push(`${show(path)} accepts any value`);
      return;
    }
    if (types.includes("string")) {
      if (marked(node)) marks.push({ path });
      else problems.push(`${show(path)} is a string with no enum, const or closed-set mark`);
    }
    if (types.includes("array")) visitArray(node, path);
    if (types.includes("object")) visitObject(node, path);
  };

  const visitArray = (node: JsonSchema, path: Path): void => {
    const items = node["items"];
    if (isObject(items) && closedString(items)) {
      if (!marked(node)) {
        problems.push(
          `${show(path)} is an array of closed strings without the closed-set mark on the array`,
        );
        return;
      }
      const max = typeof node["maxItems"] === "number" ? node["maxItems"] : MAX_COMPOSITION;
      marks.push({
        path,
        composition: { values: listedValues(items) ?? [], max: Math.min(max, MAX_COMPOSITION) },
      });
      return;
    }
    if (Array.isArray(node["prefixItems"])) {
      problems.push(`${show(path)} is a tuple: list its strings as an object's properties`);
    }
    if (items !== undefined) visit(items, [...path, { items: true }]);
  };

  const visitObject = (node: JsonSchema, path: Path): void => {
    const properties = isObject(node["properties"]) ? node["properties"] : {};
    for (const [key, value] of Object.entries(properties)) visit(value, [...path, { key }]);
    if (isObject(node["propertyNames"]) && !closedString(node["propertyNames"])) {
      problems.push(`${show(path)} has keys that are strings with no enum, const or mark`);
    }
    if (isObject(node["additionalProperties"]) || node["additionalProperties"] === true) {
      problems.push(`${show(path)} has values under keys it doesn't name`);
    }
  };

  visit(root, []);
  return { problems, marks };
}

/** The JSON Schema of a module schema, as a client sees what it accepts. */
function jsonSchema(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
}

/** Every place `path` reaches in `value`: setters for each. */
function places(value: unknown, path: Path): ((next: unknown) => void)[] {
  const step = path[0];
  if (step === undefined) return [];
  const rest = path.slice(1);
  if ("key" in step) {
    if (!isObject(value) || !(step.key in value)) return [];
    const holder = value as Record<string, unknown>;
    if (rest.length === 0) return [(next) => (holder[step.key] = next)];
    return places(holder[step.key], rest);
  }
  if (!Array.isArray(value)) return [];
  const list = value as unknown[];
  return list.flatMap((item, index) =>
    rest.length === 0 ? [(next: unknown) => (list[index] = next)] : places(item, rest),
  );
}

/** A string the engine can't know: lower-case letters and digits, 12 of them, seeded. */
function randomString(rng: RandomSource): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from({ length: 12 }, () => alphabet[rng.nextInt(alphabet.length)] ?? "x").join("");
}

/** A random value for a mark: a random string, or a random composition of the array's values. */
function randomFor(mark: Mark, rng: RandomSource): unknown {
  const { composition } = mark;
  if (composition === undefined) return randomString(rng);
  const length = 1 + rng.nextInt(Math.max(1, composition.max));
  return Array.from({ length }, () =>
    composition.values.length === 0
      ? randomString(rng)
      : composition.values[rng.nextInt(composition.values.length)],
  );
}

/**
 * Probes each mark: every place it reaches in `subjects`, with a random value, must be refused by
 * `refused`. Returns the problems, a mark never reached among them.
 */
function probe(
  where: string,
  marks: readonly Mark[],
  subjects: readonly unknown[],
  refused: (candidate: unknown, subjectIndex: number) => boolean,
  rng: RandomSource,
): string[] {
  const problems: string[] = [];
  for (const mark of marks) {
    let tried = 0;
    let accepted = false;
    for (const [index, subject] of subjects.entries()) {
      // One probe per place: each on its own copy, so the others keep their legal values.
      const count = places(structuredClone(subject), mark.path).length;
      for (let which = 0; which < count; which += 1) {
        const candidate = structuredClone(subject);
        places(candidate, mark.path)[which]?.(randomFor(mark, rng));
        tried += 1;
        if (!refused(candidate, index)) accepted = true;
      }
    }
    if (tried === 0) {
      problems.push(
        `${where} ${show(mark.path)} is marked as a closed set, but nothing reached it to probe`,
      );
    } else if (accepted) {
      problems.push(
        `${where} ${show(mark.path)} is marked as a closed set, but a random value there was accepted`,
      );
    }
  }
  return problems;
}

/** Up to {@link ACTION_STEPS} of the engine's own legal actions, each with its state and seat. */
function playedActions(combo: Combo, seed: number) {
  const { def } = combo;
  const rng = seededRandom(seed);
  const played: { state: unknown; seat: number; action: unknown }[] = [];
  let state = def.setup({ options: combo.options, seats: combo.seats, rng });
  for (let step = 0; step < ACTION_STEPS && def.result(state) === null; step += 1) {
    const seat = def.toAct(state)[0];
    if (seat === undefined) break;
    const action = def.test.randomAction(state, seat, rng, combo.resources);
    played.push({ state, seat, action });
    state = def.apply(state, seat, action, rng).state;
  }
  return played;
}

/**
 * Every problem with one rules version's `freeText: false` declaration: open strings in its option
 * and action schemas, and marks the engine doesn't keep closed. `combos` are the option sets and
 * seat counts the kit plays (resolved options); `ctx` is what `resolveOptions` sees.
 */
export function freeTextProblems(
  def: AnyGameDefinition,
  combos: readonly Combo[],
  ctx: OptionsContext | null,
  seed: number,
): string[] {
  const options = walk(jsonSchema(def.optionsSchema));
  const actions = walk(jsonSchema(def.actionSchema));
  const problems = [
    ...options.problems.map((problem) => `options ${problem}`),
    ...actions.problems.map((problem) => `action ${problem}`),
  ];
  const rng = seededRandom(seed);
  if (options.marks.length > 0) {
    const resolved = [
      ...new Map(combos.map((combo) => [JSON.stringify(combo.options), combo.options])).values(),
    ];
    problems.push(
      ...probe(
        "options",
        options.marks,
        resolved,
        (candidate) => ctx !== null && isGameError(def.resolveOptions(candidate, ctx)),
        rng,
      ),
    );
  }
  if (actions.marks.length > 0) {
    const played = combos.flatMap((combo, index) =>
      playedActions(combo, seed + index).map((entry) => ({ ...entry, combo })),
    );
    problems.push(
      ...probe(
        "action",
        actions.marks,
        played.map((entry) => entry.action),
        (candidate, index) => {
          const entry = played[index];
          if (entry === undefined) return true;
          const parsed = def.actionSchema.safeParse(candidate);
          return (
            !parsed.success ||
            isGameError(def.validate(entry.state, entry.seat, parsed.data, entry.combo.resources))
          );
        },
        rng,
      ),
    );
  }
  return problems;
}
