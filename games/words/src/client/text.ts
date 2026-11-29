/**
 * Words the board says to players: names, tiles and the answers the engine and the framework
 * give (docs/spec/games/words.md §10.3, docs/spec/05-api.md §Errors), in plain language.
 */
import type { GameEnvelope } from "@your-move/sdk";

import { BLANK } from "../engine/index.js";

/**
 * Display names by seat from the game envelope; a seat without a name is "Seat n".
 *
 * Every seat is shown by its display name alone. An AI seat must also be labelled as one (08 T31);
 * the alpha has no AI seats, so that label arrives with the AI milestone, together with the
 * `players` rows' `kind` and `aiOwnerName` this function would then read.
 */
export function seatNames(game: GameEnvelope, seats: number): string[] {
  return Array.from({ length: seats }, (_, seat) => {
    const player = game.players.find((row) => row.seat === seat);
    return player?.displayName ?? `Seat ${String(seat + 1)}`;
  });
}

/** "1 tile", "2 tiles". */
export function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** A tile as shown: its letter in capitals, `?` for a blank without a letter. */
export function shown(tile: string, letter?: string): string {
  return (letter ?? tile).toUpperCase();
}

/** A tile's spoken name. */
export function tileName(tile: string, points: number, letter?: string): string {
  if (tile === BLANK) {
    return letter === undefined ? "Blank tile" : `Blank tile standing for ${shown(tile, letter)}`;
  }
  return `${shown(tile)}, ${plural(points, "point", "points")}`;
}

const PLACEMENT_TEXT: Readonly<Record<string, string>> = {
  NOT_IN_LINE: "Tiles must all be in one row or one column.",
  GAP: "There is a gap between your tiles.",
  NOT_CONNECTED: "Your play must touch a tile already on the board.",
  START_NOT_COVERED: "The first play must cover the start square.",
  TOO_FEW_TILES: "The first play needs at least two tiles.",
  TOO_MANY_TILES: "That is more tiles than your rack holds.",
  SQUARE_OCCUPIED: "That square is already taken.",
  TILE_NOT_IN_RACK: "That tile isn't on your rack any more.",
  BLANK_NEEDS_LETTER: "Choose a letter for the blank.",
};

/** What a placement error's `detail` says, in words. */
function placementText(detail: unknown): string {
  return (
    (typeof detail === "string" ? PLACEMENT_TEXT[detail] : undefined) ??
    "Those tiles can't be played there."
  );
}

/** The words a refused play names, in capitals. */
function wordsIn(detail: unknown): string[] {
  if (typeof detail !== "object" || detail === null || !("words" in detail)) return [];
  const { words } = detail;
  return Array.isArray(words)
    ? words.filter((word): word is string => typeof word === "string").map((w) => w.toUpperCase())
    : [];
}

/**
 * A short explanation of an error from `preview` or `submit`: `text` fits the status block's lines
 * (07 §5) and `full` is everything there is to say, which differs only when `text` names some of
 * the refused words ("and more"). The board shows `text` and keeps `full` for assistive technology.
 */
export function errorParts(error: { readonly code: string; readonly detail?: unknown }): {
  readonly text: string;
  readonly full: string;
} {
  const text = errorText(error);
  if (error.code !== "INVALID_WORDS") return { text, full: text };
  const words = wordsIn(error.detail);
  return { text, full: words.length === 0 ? text : `Not in the word list: ${words.join(", ")}.` };
}

/** A short explanation of an error from `preview` or `submit`, for the player. */
export function errorText(error: { readonly code: string; readonly detail?: unknown }): string {
  switch (error.code) {
    case "INVALID_PLACEMENT":
      return placementText(error.detail);
    case "INVALID_WORDS": {
      const words = wordsIn(error.detail);
      if (words.length === 0) return "Not in the word list.";
      // As many as fit three lines in capitals: at least one, and "and more" for the rest.
      let shown = 1;
      while (shown < words.length && words.slice(0, shown + 1).join(", ").length <= 30) shown += 1;
      const named = words.slice(0, shown).join(", ");
      return `Not in the word list: ${named}${words.length > shown ? " and more" : ""}.`;
    }
    case "SWAP_NOT_ALLOWED":
      return error.detail === "BAG_TOO_SMALL"
        ? "There are too few tiles in the bag to swap."
        : "Those tiles can't be swapped.";
    case "NOT_TO_ACT":
    case "NOT_YOUR_TURN":
      return "It isn't your turn.";
    case "STALE_GAME":
      return "The game moved on while you were choosing. Your tiles are kept; the board is refreshing.";
    case "GAME_NOT_ACTIVE":
      return "This game is over.";
    case "RATE_LIMITED":
      return "Too many requests. Wait a moment and try again.";
    default:
      return `That couldn't be done (${error.code}).`;
  }
}

/** Lines the status block holds at 320 px (07 §5): its height is reserved for this many. */
export const STATUS_LINES = 3;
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
 * Which of the status entries, in order of importance, fit the block: those up to the first that
 * would take it past `STATUS_LINES`. The rest are not dropped: the board keeps them in the live
 * region for assistive technology and only hides them from the eye (07 §5), so every change is
 * still announced. `reserved` lines are already taken (by an error). The first entry always shows; the messages are written to fit on their own.
 */
export function shownCount(texts: readonly string[], reserved = 0): number {
  let used = reserved;
  let count = 0;
  for (const text of texts) {
    used += linesOf(text);
    if ((count > 0 || reserved > 0) && used > STATUS_LINES) break;
    count += 1;
  }
  return count;
}

/** The words of a score line: the first two and how many more, so the line stays short. */
export function wordsLine(
  words: readonly { readonly word: string; readonly score: number }[],
): string {
  const shown = words.slice(0, 2).map((w) => `${w.word.toUpperCase()} ${String(w.score)}`);
  const more = words.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}`;
}
