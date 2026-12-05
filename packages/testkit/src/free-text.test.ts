import { OK, type GameEngines, type GameError } from "@your-move/sdk";
import { closedSet, z } from "@your-move/sdk/schema";
import { describe, expect, it } from "vitest";

import { runKit } from "./kit.js";
import { asEngines, toyGame, toyManifest } from "./test-support.js";

type Toy = ReturnType<typeof toyGame>;

/** The kit's `freeText` failures for these engines under a manifest that declares it. */
function freeTextFailures(engines: GameEngines, declared = true): string[] {
  const report = runKit(engines, {
    mode: "fast",
    games: 2,
    manifest: declared ? { ...toyManifest, freeText: false } : toyManifest,
  });
  return report.failures
    .filter((failure) => failure.property === "freeText")
    .map((failure) => failure.message);
}

/** The toy game with a `deck` option: `known` is the set resolveOptions accepts (any if null). */
function withDeckOption(schema: z.ZodType, known: readonly string[] | null): Toy {
  const toy = toyGame();
  return {
    ...toy,
    optionsSchema: z.object({ deck: schema }).strict() as unknown as Toy["optionsSchema"],
    resolveOptions: (input): ReturnType<Toy["resolveOptions"]> => {
      const deck = (input as { deck?: unknown } | null)?.deck ?? "standard";
      if (typeof deck !== "string" || (known !== null && !known.includes(deck))) {
        return { code: "BAD_OPTIONS" };
      }
      return { deck } as unknown as ReturnType<Toy["resolveOptions"]>;
    },
    test: { ...toy.test, optionInputs: () => [{}, { deck: "short" }] },
  };
}

/** The toy game whose action also names a `word`, which validate checks against `vocabulary`. */
function withWordAction(word: z.ZodType, vocabulary: readonly string[] | null): Toy {
  const toy = toyGame();
  const spell = (letters: unknown): string =>
    Array.isArray(letters) ? letters.join("") : String(letters);
  return {
    ...toy,
    actionSchema: z.object({ card: z.number().int(), word }).strict(),
    validate: (state, seat, action): ReturnType<Toy["validate"]> => {
      const { word: given } = action as unknown as { word: unknown };
      if (vocabulary !== null && !vocabulary.includes(spell(given))) {
        return { code: "NOT_IN_HAND" } satisfies GameError;
      }
      return toy.validate(state, seat, action, {});
    },
    test: {
      ...toy.test,
      randomAction: (state, seat, rng) => ({
        ...toy.test.randomAction(state, seat, rng, {}),
        word: word instanceof z.ZodArray ? ["c", "a", "r", "d", "s"] : "cards",
      }),
    },
  };
}

describe("the freeText: false check (02 §7.2)", () => {
  it("passes a game whose options and actions hold no strings", () => {
    expect(freeTextFailures(asEngines(toyGame()))).toEqual([]);
  });

  it("isn't run for a manifest that doesn't declare it", () => {
    const open = withDeckOption(z.string(), null);
    expect(freeTextFailures(asEngines(open), false)).toEqual([]);
  });

  it("passes enum and const strings", () => {
    const listed = withDeckOption(z.enum(["standard", "short"]), ["standard", "short"]);
    expect(freeTextFailures(asEngines(listed))).toEqual([]);
  });

  it("fails a pattern-only string, whatever its pattern and length", () => {
    const patterned = withDeckOption(
      z
        .string()
        .regex(/^[a-z]{1,8}$/u)
        .max(8),
      null,
    );
    expect(freeTextFailures(asEngines(patterned))).toEqual([
      "options .deck is a string with no enum, const or closed-set mark",
    ]);
  });

  it("probes a marked string and passes it when the engine refuses an unknown value", () => {
    const marked = withDeckOption(closedSet(z.string()), ["standard", "short"]);
    expect(freeTextFailures(asEngines(marked))).toEqual([]);
  });

  it("fails a marked string the engine doesn't keep closed", () => {
    const leaky = withDeckOption(closedSet(z.string()), null);
    expect(freeTextFailures(asEngines(leaky))).toEqual([
      "options .deck is marked as a closed set, but a random value there was accepted",
    ]);
  });

  it("fails an array of closed strings without the mark on the array", () => {
    const letters = withWordAction(z.array(z.enum(["a", "c", "d", "r", "s"])), ["cards"]);
    expect(freeTextFailures(asEngines(letters))).toEqual([
      "action .word is an array of closed strings without the closed-set mark on the array",
    ]);
  });

  it("probes a marked array with a random composition", () => {
    const vocabulary = withWordAction(
      closedSet(z.array(z.enum(["a", "c", "d", "r", "s"])).max(5)),
      ["cards"],
    );
    expect(freeTextFailures(asEngines(vocabulary))).toEqual([]);
    const anything = withWordAction(
      closedSet(z.array(z.enum(["a", "c", "d", "r", "s"])).max(5)),
      null,
    );
    expect(freeTextFailures(asEngines(anything))).toEqual([
      "action .word is marked as a closed set, but a random value there was accepted",
    ]);
  });

  it("fails a mark nothing reaches, since an unprobed mark proves nothing", () => {
    const toy = toyGame();
    const unreached: Toy = {
      ...toy,
      optionsSchema: z
        .object({ open: z.boolean().optional(), theme: closedSet(z.string()).optional() })
        .strict(),
    };
    expect(freeTextFailures(asEngines(unreached))).toEqual([
      "options .theme is marked as a closed set, but nothing reached it to probe",
    ]);
  });

  it("fails a value of any type and a record keyed by free strings", () => {
    const toy = toyGame();
    const loose: Toy = {
      ...toy,
      actionSchema: z
        .object({
          card: z.number().int(),
          note: z.unknown(),
          tags: z.record(z.string(), z.number()),
        })
        .strict(),
      validate: () => OK,
    };
    expect(freeTextFailures(asEngines(loose))).toEqual([
      "action .note accepts any value",
      "action .tags has keys that are strings with no enum, const or mark",
      "action .tags has values under keys it doesn't name",
    ]);
  });

  it("reads unions, nullable and recursive schemas, tuples and arrays of objects", () => {
    const toy = toyGame();
    interface Node {
      readonly label: string;
      readonly next?: Node;
    }
    const node: z.ZodType<Node> = z.lazy(() =>
      z.object({ label: z.enum(["x", "y"]), next: node.optional() }).strict(),
    ) as unknown as z.ZodType<Node>;
    const shapes: Toy = {
      ...toy,
      actionSchema: z
        .object({
          card: z.number().int(),
          kind: z.union([z.literal("a"), z.literal("b")]).optional(),
          size: z.union([z.literal("auto"), z.number()]).optional(),
          maybe: z.string().nullable().optional(),
          chain: node.optional(),
          pair: z.tuple([z.number(), z.number()]).optional(),
          notes: z.array(z.object({ text: z.string() }).strict()).optional(),
          byColour: z.record(z.enum(["red", "blue"]), z.number()).optional(),
        })
        .strict(),
      validate: () => OK,
    };
    expect(freeTextFailures(asEngines(shapes))).toEqual([
      "action .maybe is a string with no enum, const or closed-set mark",
      "action .pair is a tuple: list its strings as an object's properties",
      "action .notes[].text is a string with no enum, const or closed-set mark",
      "action .byColour has values under keys it doesn't name",
    ]);
  });

  it("probes a marked array of marked strings with random strings, through arrays", () => {
    const toy = toyGame();
    const tagged = (refuse: boolean): Toy => ({
      ...toy,
      actionSchema: z
        .object({
          card: z.number().int(),
          rows: z
            .array(z.object({ tags: closedSet(z.array(closedSet(z.string()))) }).strict())
            .nullable(),
          grid: z.array(closedSet(z.array(closedSet(z.string())))),
        })
        .strict(),
      validate: (state, seat, action) => {
        const { rows, grid } = action as unknown as {
          rows: { tags: string[] }[] | null;
          grid: string[][];
        };
        const strange = [...(rows ?? []).map((row) => row.tags), ...grid].flat();
        if (refuse && strange.some((tag) => tag !== "ok")) {
          return { code: "NOT_IN_HAND" } satisfies GameError;
        }
        return toy.validate(state, seat, action, {});
      },
      test: {
        ...toy.test,
        randomAction: (state, seat, rng) => ({
          ...toy.test.randomAction(state, seat, rng, {}),
          // Sometimes no rows at all: the probe skips what isn't there.
          rows: rng.nextInt(2) === 0 ? null : [{ tags: ["ok"] }, { tags: [] }],
          grid: [["ok"], ["ok", "ok"]],
        }),
      },
    });
    expect(freeTextFailures(asEngines(tagged(true)))).toEqual([]);
    expect(freeTextFailures(asEngines(tagged(false)))).toEqual([
      "action .rows[].tags is marked as a closed set, but a random value there was accepted",
      "action .grid[] is marked as a closed set, but a random value there was accepted",
    ]);
  });

  it("fails closed on what it can't read: regex keys, a not around anything (A36-S-2)", () => {
    const toy = toyGame();
    const sneaky: Toy = {
      ...toy,
      actionSchema: z
        .object({
          card: z.number().int(),
          notes: z.looseRecord(z.string().regex(/^m/u), z.string()).optional(),
          wrapped: z
            .custom<string>((value) => typeof value === "string")
            .meta({ not: { type: "null" } })
            .optional(),
        })
        .strict(),
      validate: () => OK,
    };
    const failures = freeTextFailures(asEngines(sneaky));
    expect(failures).toContain("action .notes uses patternProperties, which isn't checked");
    expect(failures).toContain("action .wrapped uses not, which isn't checked");
  });
});
