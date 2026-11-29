import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyMigrationFolder } from "../db/schema-compare.js";
import { parseFeedbackArgs } from "./cli.js";
import {
  formatJson,
  formatText,
  printable,
  readFeedback,
  reporterReference,
  walWarning,
} from "./export.js";
import { readReporterKey } from "./key.js";

const MIGRATIONS = fileURLToPath(new URL("../../../packages/server/migrations", import.meta.url));
const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);
/** The operator's reporter key (09 §1.2). */
const KEY = new Uint8Array(randomBytes(32));

const SAM = { id: "6a0f1c2e-1111-4a5b-9c8d-000000000001", email: "sam.smith@example.org" };
const BEA = { id: "6a0f1c2e-2222-4a5b-9c8d-000000000002", email: "bea.jones@example.org" };

/** Ids in the order the rows were stored, which is the export's order within a millisecond. */
const IDS = {
  first: "00000000-0000-4000-8000-00000000000a",
  sameMsLater: "00000000-0000-4000-8000-000000000001",
  hostile: "00000000-0000-4000-8000-00000000000c",
  last: "00000000-0000-4000-8000-00000000000d",
};
const HOSTILE = "clear\u001b[2J me\u202Eevil\u2028next \\u{41} back\\slash\tand\nline";

let dir: string;
let file: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "feedback-export-"));
  file = join(dir, "app.sqlite");
  const db = new DatabaseSync(file);
  // As the server keeps it (apps/node), so the export is shown to read a WAL-mode file.
  db.exec("PRAGMA journal_mode = WAL");
  applyMigrationFolder(db, MIGRATIONS);
  const user = db.prepare(
    "INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  user.run(SAM.id, SAM.email, "Sam Smith", T0, T0);
  user.run(BEA.id, BEA.email, "Bea Jones", T0, T0);
  const insert = db.prepare(
    "INSERT INTO feedback (id, user_id, kind, text, screen, app_version, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run(
    IDS.first,
    SAM.id,
    "bug",
    "The board won't load.",
    "/g/:id",
    "0a1b2c3d4e5f",
    "UA/1",
    T0,
  );
  // Stored later in the same millisecond, with an id that sorts first: rowid keeps the order.
  insert.run(IDS.sameMsLater, BEA.id, "idea", "More games?", null, null, null, T0);
  // Written past the API's checks, as a hostile or damaged row would be.
  insert.run(IDS.hostile, SAM.id, "bug", HOSTILE, "/", "1", "Bad\u009b31mUA\nX", T0 + 60_000);
  insert.run(IDS.last, BEA.id, "idea", "Thanks!", "/settings", null, null, T0 + 120_000);
  db.close();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("readFeedback", () => {
  it("reads every item oldest first, rows of one millisecond in the order they were stored", () => {
    const items = readFeedback(file, { kind: "all" }, KEY);
    expect(items.map((item) => item.id)).toEqual([
      IDS.first,
      IDS.sameMsLater,
      IDS.hostile,
      IDS.last,
    ]);
    expect(items[0]).toEqual({
      id: IDS.first,
      createdAt: "2026-11-28T09:00:00.000Z",
      kind: "bug",
      screen: "/g/:id",
      appVersion: "0a1b2c3d4e5f",
      userAgent: "UA/1",
      reporter: reporterReference(KEY, SAM.id),
      text: "The board won't load.",
    });
    expect(items[1]).toMatchObject({ screen: null, appVersion: null, userAgent: null });
  });

  it("names the sender only by a stable reference that is neither the user id nor their address", () => {
    const items = readFeedback(file, { kind: "all" }, KEY);
    const sam = reporterReference(KEY, SAM.id);
    expect(sam).toMatch(/^[0-9a-f]{12}$/u);
    expect(sam).toBe(
      createHmac("sha256", KEY).update(`feedback-reporter/v1:${SAM.id}`).digest("hex").slice(0, 12),
    );
    // Keyed (A28-P-1/S-1): not the plain hash anyone with a user id could compute, different
    // under another key, and the same every time under one.
    expect(sam).not.toBe(
      createHash("sha256").update(`feedback-reporter/v1:${SAM.id}`).digest("hex").slice(0, 12),
    );
    expect(reporterReference(new Uint8Array(randomBytes(32)), SAM.id)).not.toBe(sam);
    expect(reporterReference(KEY, SAM.id)).toBe(sam);
    expect(items.filter((item) => item.reporter === sam).map((item) => item.id)).toEqual([
      IDS.first,
      IDS.hostile,
    ]);
    expect(reporterReference(KEY, BEA.id)).not.toBe(sam);
    const everything = JSON.stringify(items) + formatText(items) + formatJson(items);
    for (const secret of [SAM.id, BEA.id, SAM.email, BEA.email, "Sam Smith", "Bea Jones"]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("--since a time keeps the items from that time on", () => {
    expect(
      readFeedback(file, { kind: "time", at: T0 + 60_000 }, KEY).map((item) => item.id),
    ).toEqual([IDS.hostile, IDS.last]);
    expect(readFeedback(file, { kind: "time", at: T0 + 120_001 }, KEY)).toEqual([]);
  });

  it("--since an id keeps the items after that one, a later row of the same millisecond included", () => {
    expect(readFeedback(file, { kind: "id", id: IDS.first }, KEY).map((item) => item.id)).toEqual([
      IDS.sameMsLater,
      IDS.hostile,
      IDS.last,
    ]);
    expect(readFeedback(file, { kind: "id", id: IDS.last }, KEY)).toEqual([]);
  });

  it("an id it doesn't know is an error, never everything", () => {
    expect(() =>
      readFeedback(file, { kind: "id", id: "00000000-0000-4000-8000-0000000000ff" }, KEY),
    ).toThrow("no feedback item has that id");
  });

  it("writes nothing: the file is unchanged, nothing appears beside it, and a read-only directory works", () => {
    const before = readFileSync(file);
    const listing = readdirSync(dir).sort();
    chmodSync(dir, 0o555);
    try {
      expect(readFeedback(file, { kind: "all" }, KEY)).toHaveLength(4);
    } finally {
      chmodSync(dir, 0o755);
    }
    readFeedback(file, { kind: "all" }, KEY);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(listing);
  });

  it("refuses a database without the table, and a missing file", () => {
    const other = join(dir, "other.sqlite");
    const db = new DatabaseSync(other);
    db.exec("CREATE TABLE users (id TEXT)");
    db.close();
    expect(() => readFeedback(other, { kind: "all" }, KEY)).toThrow("no feedback table");
    expect(() => readFeedback(join(dir, "missing.sqlite"), { kind: "all" }, KEY)).toThrow();
    expect(readdirSync(dir)).not.toContain("missing.sqlite");
  });
});

/** One item, for the formatting tests. */
const ITEM = {
  id: IDS.first,
  createdAt: "2026-11-28T09:00:00.000Z",
  kind: "bug",
  screen: null,
  appVersion: null,
  userAgent: null,
  reporter: "0123456789ab",
  text: "",
} as const;

/** A control, format, separator or bidi character, raw. */
const RAW_UNSAFE =
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is looked for
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069]/u;

describe("formatText", () => {
  const items = () => readFeedback(file, { kind: "all" }, KEY);

  it("prints each item's fields, and says so when there are none", () => {
    const text = formatText(items());
    expect(text).toContain("4 feedback items, oldest first");
    expect(text).toContain(`${IDS.first}  2026-11-28T09:00:00.000Z  problem`);
    expect(text).toContain(`  reporter: ${reporterReference(KEY, SAM.id)}`);
    expect(text).toContain("  screen: /g/:id");
    expect(text).toContain("  app version: 0a1b2c3d4e5f");
    expect(text).toContain("  user agent: UA/1");
    expect(text).toContain("    The board won't load.");
    expect(text).toContain(`${IDS.sameMsLater}  2026-11-28T09:00:00.000Z  idea`);
    expect(text).toContain("  screen: (none)");
    expect(formatText([])).toBe("No feedback.\n");
    expect(formatText(items().slice(0, 1))).toContain("1 feedback item, oldest first");
  });

  it("escapes every control, bidi and separator character, keeping the text's tabs and lines", () => {
    const text = formatText(items());
    expect(text).not.toMatch(RAW_UNSAFE);
    expect(text).toContain(
      "    clear\\u{001B}[2J me\\u{202E}evil\\u{2028}next \\\\u{41} back\\\\slash\tand\n    line",
    );
    // Outside the text, a line break is escaped too.
    expect(text).toContain("  user agent: Bad\\u{009B}31mUA\\u{000A}X");
  });

  it("keeps a zero-width joiner only between two emoji (A28-S-5)", () => {
    expect(printable("👩\u200D💻", true)).toBe("👩\u200D💻");
    // A skin tone or the emoji presentation selector may sit before it, as in real sequences.
    expect(printable("👩\u{1F3FD}\u200D💻")).toBe("👩\u{1F3FD}\u200D💻");
    expect(printable("❤\u{FE0F}\u200D🔥")).toBe("❤\u{FE0F}\u200D🔥");
    expect(printable("a\u200Db")).toBe("a\\u{200D}b");
    expect(printable("👩\u200Da")).toBe("👩\\u{200D}a");
    expect(printable("a\u200D💻")).toBe("a\\u{200D}💻");
    expect(printable("\u200D💻")).toBe("\\u{200D}💻");
    expect(printable("👩\u200D")).toBe("👩\\u{200D}");
    expect(printable("a\u200Bb")).toBe("a\\u{200B}b");
  });

  it("escapes combining marks in runs of more than three, and keeps shorter ones (A28-S-5)", () => {
    expect(printable("e\u0301")).toBe("e\u0301");
    expect(printable("e\u0301\u0302\u0303")).toBe("e\u0301\u0302\u0303");
    expect(printable("e\u0301\u0302\u0303\u0304")).toBe("e\\u{0301}\\u{0302}\\u{0303}\\u{0304}");
    const stacked = `Z${"\u0336".repeat(40)}`;
    expect(printable(stacked)).not.toMatch(/\p{Mn}/u);
    expect(formatJson([{ ...ITEM, text: stacked }])).not.toMatch(/\p{Mn}/u);
    expect((JSON.parse(formatJson([{ ...ITEM, text: stacked }])) as { text: string }).text).toBe(
      stacked,
    );
  });
});

describe("formatJson", () => {
  it("writes one object a line that decodes to the stored fields, with nothing unsafe raw", () => {
    const items = readFeedback(file, { kind: "all" }, KEY);
    const lines = formatJson(items).split("\n");
    expect(lines.pop()).toBe("");
    expect(lines).toHaveLength(4);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(items);
    expect(formatJson(items)).not.toMatch(RAW_UNSAFE);
    expect((JSON.parse(lines[2] ?? "") as { text: string }).text).toBe(HOSTILE);
    expect(formatJson([])).toBe("");
  });
});

describe("parseFeedbackArgs", () => {
  const ENV = { FEEDBACK_REPORTER_KEY_FILE: "k" };

  it("refuses to run without a reporter key file (A28-P-1/S-1)", () => {
    expect(() => parseFeedbackArgs(["app.sqlite"])).toThrow("the reporter key is needed");
    expect(() => parseFeedbackArgs(["app.sqlite"], { FEEDBACK_REPORTER_KEY_FILE: "" })).toThrow(
      "the reporter key is needed",
    );
  });

  it("takes the file, and reads everything as text by default", () => {
    expect(parseFeedbackArgs(["app.sqlite", "--reporter-key-file", "k"])).toEqual({
      file: "app.sqlite",
      keyFile: "k",
      since: { kind: "all" },
      json: false,
    });
    expect(
      parseFeedbackArgs(["app.sqlite"], { FEEDBACK_REPORTER_KEY_FILE: "/keys/r" }).keyFile,
    ).toBe("/keys/r");
  });

  it.each([
    ["2026-11-28", Date.UTC(2026, 10, 28)],
    ["2026-11-28T09:30Z", Date.UTC(2026, 10, 28, 9, 30)],
    ["2026-11-28T09:30:15.250+11:00", Date.UTC(2026, 10, 27, 22, 30, 15, 250)],
  ])("--since %s is a time", (value, at) => {
    expect(parseFeedbackArgs(["app.sqlite", "--since", value, "--json"], ENV)).toEqual({
      file: "app.sqlite",
      keyFile: "k",
      since: { kind: "time", at },
      json: true,
    });
  });

  it("--since an id", () => {
    expect(parseFeedbackArgs(["app.sqlite", `--since=${IDS.first}`], ENV).since).toEqual({
      kind: "id",
      id: IDS.first,
    });
  });

  it.each(["yesterday", "2026-11-28T09:30", "2026-13-45", "12345", ""])(
    "refuses --since %j",
    (value) => {
      expect(() => parseFeedbackArgs(["app.sqlite", "--since", value], ENV)).toThrow(
        "--since takes",
      );
    },
  );

  it("needs exactly one file", () => {
    expect(() => parseFeedbackArgs([], ENV)).toThrow("expected one database file");
    expect(() => parseFeedbackArgs(["a.sqlite", "b.sqlite"], ENV)).toThrow(
      "expected one database file",
    );
  });
});

describe("readReporterKey (A28-P-1/S-1)", () => {
  const keyDir = mkdtempSync(join(tmpdir(), "feedback-key-"));
  afterAll(() => {
    rmSync(keyDir, { recursive: true, force: true });
  });
  let n = 0;
  function keyFile(text: string, mode = 0o600): string {
    n += 1;
    const path = join(keyDir, `key-${String(n)}`);
    writeFileSync(path, text, { mode });
    chmodSync(path, mode);
    return path;
  }
  const key = randomBytes(32);

  it("reads base64 of 32 or more bytes from an owner-only file, its newline ignored", () => {
    expect(Buffer.from(readReporterKey(keyFile(`${key.toString("base64")}\n`)))).toEqual(key);
    expect(readReporterKey(keyFile(randomBytes(48).toString("base64"), 0o400))).toHaveLength(48);
  });

  it.each([
    ["group-readable", 0o640],
    ["world-readable", 0o604],
    ["group-writable", 0o620],
  ])("refuses a %s file", (_name, mode) => {
    expect(() => readReporterKey(keyFile(key.toString("base64"), mode))).toThrow(
      "can be read by others",
    );
  });

  it.each([
    ["too short", randomBytes(31).toString("base64")],
    ["empty", ""],
  ])("refuses a key that is %s", (_name, text) => {
    expect(() => readReporterKey(keyFile(text))).toThrow("at least 32 bytes");
  });

  it.each([
    ["not base64", "not a key at all, just words here!!"],
    ["base64url", key.toString("base64url")],
    ["hex", key.toString("hex").slice(0, 63)],
  ])("refuses a file that is %s", (_name, text) => {
    expect(() => readReporterKey(keyFile(text))).toThrow("must hold base64");
  });

  it("refuses a missing file or a directory, never quoting the path", () => {
    expect(() => readReporterKey(join(keyDir, "missing"))).toThrow(
      /^the reporter key file can't be read$/u,
    );
    expect(() => readReporterKey(keyDir)).toThrow("isn't a regular file");
  });
});

describe("walWarning (A28-P-2)", () => {
  const walDir = mkdtempSync(join(tmpdir(), "feedback-wal-"));
  afterAll(() => {
    rmSync(walDir, { recursive: true, force: true });
  });

  it("warns only for a non-empty -wal file beside the copy", () => {
    const copy = join(walDir, "copy.sqlite");
    writeFileSync(copy, "");
    expect(walWarning(copy)).toBeNull();
    writeFileSync(`${copy}-wal`, "");
    expect(walWarning(copy)).toBeNull();
    writeFileSync(`${copy}-wal`, "pages");
    expect(walWarning(copy)).toContain("non-empty -wal file");
  });
});
