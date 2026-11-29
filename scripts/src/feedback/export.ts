/**
 * The feedback export (docs/spec/09-operations.md §1.2, 08 T32; alpha A28): reads the `feedback`
 * table (04) of a copy of a Node deployment's database and prints it for the operator, who turns
 * items into issues with tooling of their own. The file is opened read-only and immutable, so
 * nothing is written to it or beside it. The sender appears only as a reference keyed with a
 * secret the operator holds, never their email address or display name (neither is read), and
 * every field is escaped so a message can't drive the operator's terminal.
 */
import { createHmac } from "node:crypto";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { z } from "zod";

/** One feedback item as the export prints it. */
export interface FeedbackItem {
  readonly id: string;
  /** ISO 8601, UTC. */
  readonly createdAt: string;
  readonly kind: "bug" | "idea";
  readonly screen: string | null;
  readonly appVersion: string | null;
  readonly userAgent: string | null;
  /** Pseudonymous: the same for every item one account sends, and naming no one. */
  readonly reporter: string;
  readonly text: string;
}

/** Where to start: every item, those from a time on, or those after a given item. */
export type Since =
  | { readonly kind: "all" }
  | { readonly kind: "time"; readonly at: number }
  | { readonly kind: "id"; readonly id: string };

const ROW = z.object({
  id: z.string(),
  user_id: z.string(),
  kind: z.enum(["bug", "idea"]),
  text: z.string(),
  screen: z.string().nullable(),
  app_version: z.string().nullable(),
  user_agent: z.string().nullable(),
  created_at: z.number().int(),
});

const COLUMNS = "id, user_id, kind, text, screen, app_version, user_agent, created_at";
/** Oldest first; rows from the same millisecond in the order they were stored. */
const ORDER = "ORDER BY created_at, rowid";

/**
 * The reporter reference (09 §1.2, review A28-P-1/S-1): the first 12 hex characters of
 * HMAC-SHA256, under the operator's reporter key, of a fixed label and the user id. Stable for one
 * key, so one person's reports can be grouped; without the key it can't be computed from a user
 * id, which other players see in game envelopes, so a reference copied into a tracker can't be
 * matched to a player by anyone who reads the tracker and plays.
 */
export function reporterReference(key: Uint8Array, userId: string): string {
  return createHmac("sha256", key)
    .update(`feedback-reporter/v1:${userId}`)
    .digest("hex")
    .slice(0, 12);
}

/**
 * A warning when the copy has a non-empty `-wal` file beside it: its last writes are there, and
 * the immutable open doesn't read them (review A28-P-2). Null otherwise.
 */
export function walWarning(file: string): string | null {
  let size = 0;
  try {
    size = statSync(`${file}-wal`).size;
  } catch {
    return null;
  }
  return size > 0
    ? "warning: this copy has a non-empty -wal file beside it, whose writes are not read; take the copy with the SQLite backup API, `sqlite3 .backup` or `VACUUM INTO` instead (09 §1.2)"
    : null;
}

/** Opens the database file read-only and immutable: no write, no `-wal` or `-shm` beside it. */
function openReadOnly(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

/** The feedback in `file`, oldest first, from `since` on, senders referenced under `key`. */
export function readFeedback(file: string, since: Since, key: Uint8Array): FeedbackItem[] {
  const db = openReadOnly(file);
  try {
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'feedback'")
      .get();
    if (hasTable === undefined) {
      throw new Error(
        "the database has no feedback table: is it this app's, migrated to 0003_feedback or later?",
      );
    }
    let rows: unknown[];
    if (since.kind === "all") {
      rows = db.prepare(`SELECT ${COLUMNS} FROM feedback ${ORDER}`).all();
    } else if (since.kind === "time") {
      rows = db
        .prepare(`SELECT ${COLUMNS} FROM feedback WHERE created_at >= ? ${ORDER}`)
        .all(since.at);
    } else {
      // An id it doesn't know is an error, never "everything" (09 §1.2).
      if (db.prepare("SELECT 1 FROM feedback WHERE id = ?").get(since.id) === undefined) {
        throw new Error("no feedback item has that id");
      }
      rows = db
        .prepare(
          `SELECT ${COLUMNS} FROM feedback WHERE (created_at, rowid) > (SELECT created_at, rowid FROM feedback WHERE id = ?) ${ORDER}`,
        )
        .all(since.id);
    }
    return rows.map((raw) => {
      const row = ROW.parse(raw);
      return {
        id: row.id,
        createdAt: new Date(row.created_at).toISOString(),
        kind: row.kind,
        screen: row.screen,
        appVersion: row.app_version,
        userAgent: row.user_agent,
        reporter: reporterReference(key, row.user_id),
        text: row.text,
      };
    });
  } finally {
    db.close();
  }
}

/**
 * Characters that could act on a terminal or disguise text: controls, format characters (bidi
 * overrides and isolates and the zero-width characters among them), the line and paragraph
 * separators, and runs of more than three combining marks, which can stack over the lines around
 * them (review A28-S-5). A backslash is matched too, to be doubled.
 */
const UNSAFE = /\\|\p{Mn}{4,}|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const ZWJ = "\u200D";
/** An emoji just before a joiner, optionally with a skin tone or the emoji presentation selector. */
// An alternation, not a class: V8 failed to match `[\p{Emoji_Modifier}\u{FE0F}]?` before `$`.
const EMOJI_BEFORE = /\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\u{FE0F})?$/u;
const EMOJI_AFTER = /^\p{Extended_Pictographic}/u;

/** Whether the joiner at `offset` joins two emoji, as in family or profession sequences. */
function joinsEmoji(whole: string, offset: number): boolean {
  return (
    EMOJI_BEFORE.test(whole.slice(Math.max(0, offset - 4), offset)) &&
    EMOJI_AFTER.test(whole.slice(offset + 1, offset + 3))
  );
}

const codePoint = (char: string): string =>
  (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");

/**
 * `value` safe to print: each unsafe character written as `\u{…}` and a backslash as `\\`, so an
 * escape in the output can't be mistaken for one typed in the message. A joiner between two emoji
 * is kept; with `lines`, so are tab and line feed.
 */
export function printable(value: string, lines = false): string {
  return value.replace(UNSAFE, (match: string, offset: number, whole: string) => {
    if (match === "\\") return "\\\\";
    if (match === ZWJ && joinsEmoji(whole, offset)) return match;
    if (lines && (match === "\n" || match === "\t")) return match;
    return Array.from(match, (char) => `\\u{${codePoint(char)}}`).join("");
  });
}

/** The characters `--json` writes as JSON `\u` escapes: as above, the joiner always included. */
const JSON_UNSAFE = /\p{Mn}{4,}|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** The items for a person to read, each field escaped. */
export function formatText(items: readonly FeedbackItem[]): string {
  if (items.length === 0) return "No feedback.\n";
  const blocks = items.map((item) => {
    const field = (name: string, value: string | null) =>
      `  ${name}: ${value === null ? "(none)" : printable(value)}`;
    const text = printable(item.text, true)
      .split("\n")
      .map((line) => `    ${line}`)
      .join("\n");
    return [
      `${printable(item.id)}  ${item.createdAt}  ${item.kind === "bug" ? "problem" : "idea"}`,
      field("reporter", item.reporter),
      field("screen", item.screen),
      field("app version", item.appVersion),
      field("user agent", item.userAgent),
      text,
    ].join("\n");
  });
  const count = `${String(items.length)} feedback item${items.length === 1 ? "" : "s"}, oldest first`;
  return `${count}\n\n${blocks.join("\n\n")}\n`;
}

/**
 * One JSON object a line, for tooling. The unsafe characters are written as JSON `\u` escapes
 * (`JSON.stringify` leaves C1 controls, bidi characters and the separators as they are), so the
 * lines stay valid JSON, decode to the stored text, and print safely.
 */
export function formatJson(items: readonly FeedbackItem[]): string {
  return items
    .map(
      (item) =>
        `${JSON.stringify(item).replace(JSON_UNSAFE, (char) =>
          Array.from(
            { length: char.length },
            (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`,
          ).join(""),
        )}\n`,
    )
    .join("");
}
