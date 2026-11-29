/**
 * The feedback export (docs/spec/09-operations.md §1.2, 08 T32; alpha A28): reads the `feedback`
 * table (04) of a copy of a Node deployment's database and prints it for the operator, who turns
 * items into issues with tooling of their own. The file is opened read-only and immutable, so
 * nothing is written to it or beside it. The sender appears only as a pseudonymous reference,
 * never their email address or display name (neither is read), and every field is escaped so a
 * message can't drive the operator's terminal.
 */
import { createHash } from "node:crypto";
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
 * The reporter reference (09 §1.2): the first 12 hex characters of SHA-256 over a fixed label and
 * the user id. Not the id itself, which other players see in game envelopes, so a reference copied
 * into a tracker can't be matched to a player by anyone who only has the API.
 */
export function reporterReference(userId: string): string {
  return createHash("sha256").update(`feedback-reporter/v1:${userId}`).digest("hex").slice(0, 12);
}

/** Opens the database file read-only and immutable: no write, no `-wal` or `-shm` beside it. */
function openReadOnly(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

/** The feedback in `file`, oldest first, from `since` on. */
export function readFeedback(file: string, since: Since): FeedbackItem[] {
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
        reporter: reporterReference(row.user_id),
        text: row.text,
      };
    });
  } finally {
    db.close();
  }
}

/**
 * Characters that could act on a terminal or disguise text: controls, format characters (bidi
 * overrides and isolates among them) and the line and paragraph separators. The zero-width joiner
 * inside emoji sequences is harmless and kept.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const ZWJ = "\u200D";

const codePoint = (char: string): string =>
  (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");

/**
 * `value` safe to print: each unsafe character written as `\u{…}` and a backslash as `\\`, so an
 * escape in the output can't be mistaken for one typed in the message. With `lines`, tab and line
 * feed are kept.
 */
export function printable(value: string, lines = false): string {
  return value.replace(/\\/gu, "\\\\").replace(UNSAFE, (char) => {
    if (char === ZWJ || (lines && (char === "\n" || char === "\t"))) return char;
    return `\\u{${codePoint(char)}}`;
  });
}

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
        `${JSON.stringify(item).replace(UNSAFE, (char) =>
          Array.from(
            { length: char.length },
            (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`,
          ).join(""),
        )}\n`,
    )
    .join("");
}
