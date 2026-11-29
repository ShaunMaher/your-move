/**
 * Words the board says to players: names, the answers the engine and the framework give
 * (docs/spec/games/paths.md §7, docs/spec/05-api.md §Errors) and the accessible names of the
 * board's parts (paths §8), in plain language.
 */
import type { GameEnvelope } from "@your-move/sdk";

import { lookName } from "./art.js";
import { notchName } from "./layout.js";

/**
 * Display names by seat from the game envelope; a seat without a name is "Seat n".
 *
 * Every seat is shown by its display name alone. An AI seat must also be labelled as one (08 T31);
 * the alpha has no AI seats, so that label arrives with the AI milestone, together with the
 * `players` rows' `kind` and `aiOwnerName` this function would then read. Seats that share a
 * display name get their marker's look added ("Ann (orange square)"), so text never says only "Ann".
 */
export function seatNames(game: GameEnvelope, seats: number): string[] {
  return distinct(
    Array.from({ length: seats }, (_, seat) => {
      const player = game.players.find((row) => row.seat === seat);
      return player?.displayName ?? `Seat ${String(seat + 1)}`;
    }),
  );
}

/** People may share a display name (a join link takes anyone): the marker tells them apart. */
export function distinct(names: readonly string[]): string[] {
  return names.map((name, seat) =>
    names.filter((other) => other === name).length > 1 ? `${name} (${lookName(seat)})` : name,
  );
}

/** "1 tile", "2 tiles". */
export function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** The refusal of a placement while another tile or turn keeps your marker on the board. */
const BLOCKED = "Another tile or turn keeps you in, so you can't play this one.";

/** Longest name the status block spells out; the players list always has the whole name. */
const SHORT_NAME = 12;

/** A name cut to fit the status block (07 §5): the first 11 graphemes and an ellipsis when long. */
export function shortName(name: string): string {
  const graphemes = Array.from(new Intl.Segmenter().segment(name), (part) => part.segment);
  return graphemes.length <= SHORT_NAME ? name : `${graphemes.slice(0, SHORT_NAME - 1).join("")}…`;
}

/**
 * The names the status block uses: each display name cut first, then told apart (`distinct`), so
 * two long names that start alike still get their marker's look ("Bartholomew… (blue circle)"),
 * which cutting after `distinct` would have lost. Callers use these as they are.
 */
export function statusNames(game: GameEnvelope, seats: number): string[] {
  return distinct(
    Array.from({ length: seats }, (_, seat) => {
      const player = game.players.find((row) => row.seat === seat);
      return shortName(player?.displayName ?? `Seat ${String(seat + 1)}`);
    }),
  );
}

/**
 * "A", "A and B", or "3 markers" when there are more than two or the names are long: names in the
 * status block stay short so its size can be fixed (07 §5). `names` are `statusNames`.
 */
export function briefList(names: readonly string[]): string {
  if (names.length === 0) return "";
  const named = names.join(" and ");
  return names.length > 2 || named.length > BRIEF_CHARS ? `${String(names.length)} markers` : named;
}

/** Names that take more room than this in a list are counted instead. */
const BRIEF_CHARS = 20;

/** The other markers a placement would put out, as the verdict's tail: "Ann and Bo", "3 others". */
export function alsoOut(names: readonly string[]): string {
  if (names.length === 0) return "";
  const named = names.join(" and ");
  return names.length > 2 || named.length > BRIEF_CHARS ? `${String(names.length)} others` : named;
}

/** The prompt at the start of a tile turn (paths §8). */
export const PROMPT = "Choose a tile. Tap it again, or press Rotate, to turn it.";
/** The prompt at the start of the marker phase (paths §8). */
export const MARKER_PROMPT = "Tap an edge square, then choose a notch for your marker.";
/** What the status says off turn, while a tile is chosen to plan with. */
export const OFF_TURN = "Not your turn. Board may change.";

/**
 * What the chosen tile and turn would do, in words (paths §8): one short paragraph, at most three
 * lines at 320 px, so the status block can be a fixed size. `others` is `alsoOut` of the other
 * markers it would put out, or "".
 */
export function verdictText(v: {
  readonly eliminatesYou: boolean;
  readonly blocked: boolean;
  readonly avoid: boolean;
  readonly others: string;
}): string {
  if (v.eliminatesYou && v.blocked) return `Warning: you'd be out. ${BLOCKED}`;
  const tail = v.others === "" ? "" : ` Also out: ${v.others}.`;
  if (!v.eliminatesYou) return `Your marker would stay on the board.${tail}`;
  const head = v.avoid
    ? "Warning: you'd be out. Every choice does the same, so you must play one."
    : "Warning: your marker would run off the board and you'd be out.";
  return `${head}${tail}`;
}

/** The name of a square: "Row 2, column 5, empty, your marker faces this square" (paths §8). */
export function squareName(
  r: number,
  c: number,
  state: { tile: boolean; facing: readonly string[]; youFace: boolean },
): string {
  const parts = [`Row ${String(r + 1)}`, `column ${String(c + 1)}`];
  parts.push(state.tile ? "tile placed" : "empty");
  if (state.youFace) parts.push("your marker faces this square");
  for (const name of state.facing) parts.push(`${name}'s marker faces this square`);
  return parts.join(", ");
}

/** The name of an edge notch button: "Top edge, left notch, free" (paths §8). */
export function notchButtonName(n: number, free: boolean): string {
  return `${notchName(n)}, ${free ? "free" : "occupied"}`;
}

/** The name of a hand tile: "Tile 3 of 3, rotated 90 degrees; your marker would survive" (paths §8). */
export function handTileName(
  index: number,
  count: number,
  rotation: number,
  eliminates: boolean | null,
): string {
  const base = `Tile ${String(index + 1)} of ${String(count)}, rotated ${String(rotation * 90)} degrees`;
  if (eliminates === null) return base;
  return `${base}; your marker would ${eliminates ? "be eliminated" : "survive"}`;
}

/** A short explanation of an error from `submit`, for the player. */
export function errorText(error: { readonly code: string; readonly detail?: unknown }): string {
  switch (error.code) {
    case "SELF_ELIMINATION_AVOIDABLE":
      return BLOCKED;
    case "NOTCH_OCCUPIED":
      return "Another marker is already on that notch. Pick a different one.";
    case "NOT_IN_HAND":
      return "That tile isn't in your hand any more. The board is refreshing.";
    case "NOT_TO_ACT":
    case "NOT_YOUR_TURN":
    case "WRONG_PHASE":
      return "It isn't your turn.";
    case "STALE_GAME":
      return "The game moved on while you were choosing. The board is refreshing.";
    case "GAME_NOT_ACTIVE":
      return "This game is over.";
    case "RATE_LIMITED":
      return "Too many requests. Wait a moment and try again.";
    default:
      return `That couldn't be done (${error.code}).`;
  }
}

/** One thing the status block says; the lower the rank, the more it matters. */
export interface StatusLine {
  readonly rank: number;
  readonly tone?: "bad" | "ok";
  readonly text: string;
}

/** Lines the status block holds at 320 px (07 §5): its height is reserved for this many. */
export const STATUS_LINES = 4;
/** A line of the status block at 320 px holds at least this many characters (kept low on purpose). */
const LINE_CHARS = 34;

/** How many lines of the status block a text takes, never fewer than one. */
export function linesOf(text: string): number {
  return Math.max(1, Math.ceil(weight(text) / LINE_CHARS));
}

/** A text's width in lower-case characters: capitals and digits are wider, a long word is no shorter. */
function weight(text: string): number {
  let width = 0;
  for (const char of text) width += /[\p{Lu}\p{N}]/u.test(char) ? 1.5 : 1;
  return width;
}

/**
 * The lines that don't fit the block, taking them by rank until the block is full. The board hides
 * them from the eye and keeps them in the live region, so they are still announced. The most
 * important line always shows.
 */
export function hiddenLines(lines: readonly StatusLine[]): ReadonlySet<StatusLine> {
  const hidden = new Set<StatusLine>();
  let used = 0;
  let full = false;
  for (const line of [...lines].sort((a, b) => a.rank - b.rank)) {
    used += linesOf(line.text);
    if (full || (used > STATUS_LINES && used > linesOf(line.text))) {
      full = true;
      hidden.add(line);
    }
  }
  return hidden;
}
