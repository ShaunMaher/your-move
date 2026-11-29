import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyMigrationFolder } from "../db/schema-compare.js";
import { parseFeedbackArgs } from "./cli.js";
import { formatJson, formatText, printable, readFeedback, reporterReference } from "./export.js";

const MIGRATIONS = fileURLToPath(new URL("../../../packages/server/migrations", import.meta.url));
const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);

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
    const items = readFeedback(file, { kind: "all" });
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
      reporter: reporterReference(SAM.id),
      text: "The board won't load.",
    });
    expect(items[1]).toMatchObject({ screen: null, appVersion: null, userAgent: null });
  });

  it("names the sender only by a stable reference that is neither the user id nor their address", () => {
    const items = readFeedback(file, { kind: "all" });
    const sam = reporterReference(SAM.id);
    expect(sam).toMatch(/^[0-9a-f]{12}$/u);
    expect(sam).toBe(
      createHash("sha256").update(`feedback-reporter/v1:${SAM.id}`).digest("hex").slice(0, 12),
    );
    expect(items.filter((item) => item.reporter === sam).map((item) => item.id)).toEqual([
      IDS.first,
      IDS.hostile,
    ]);
    expect(reporterReference(BEA.id)).not.toBe(sam);
    const everything = JSON.stringify(items) + formatText(items) + formatJson(items);
    for (const secret of [SAM.id, BEA.id, SAM.email, BEA.email, "Sam Smith", "Bea Jones"]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("--since a time keeps the items from that time on", () => {
    expect(readFeedback(file, { kind: "time", at: T0 + 60_000 }).map((item) => item.id)).toEqual([
      IDS.hostile,
      IDS.last,
    ]);
    expect(readFeedback(file, { kind: "time", at: T0 + 120_001 })).toEqual([]);
  });

  it("--since an id keeps the items after that one, a later row of the same millisecond included", () => {
    expect(readFeedback(file, { kind: "id", id: IDS.first }).map((item) => item.id)).toEqual([
      IDS.sameMsLater,
      IDS.hostile,
      IDS.last,
    ]);
    expect(readFeedback(file, { kind: "id", id: IDS.last })).toEqual([]);
  });

  it("an id it doesn't know is an error, never everything", () => {
    expect(() =>
      readFeedback(file, { kind: "id", id: "00000000-0000-4000-8000-0000000000ff" }),
    ).toThrow("no feedback item has that id");
  });

  it("writes nothing: the file is unchanged, nothing appears beside it, and a read-only directory works", () => {
    const before = readFileSync(file);
    const listing = readdirSync(dir).sort();
    chmodSync(dir, 0o555);
    try {
      expect(readFeedback(file, { kind: "all" })).toHaveLength(4);
    } finally {
      chmodSync(dir, 0o755);
    }
    readFeedback(file, { kind: "all" });
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(listing);
  });

  it("refuses a database without the table, and a missing file", () => {
    const other = join(dir, "other.sqlite");
    const db = new DatabaseSync(other);
    db.exec("CREATE TABLE users (id TEXT)");
    db.close();
    expect(() => readFeedback(other, { kind: "all" })).toThrow("no feedback table");
    expect(() => readFeedback(join(dir, "missing.sqlite"), { kind: "all" })).toThrow();
    expect(readdirSync(dir)).not.toContain("missing.sqlite");
  });
});

/** A control, format, separator or bidi character, raw. */
const RAW_UNSAFE =
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is looked for
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069]/u;

describe("formatText", () => {
  const items = () => readFeedback(file, { kind: "all" });

  it("prints each item's fields, and says so when there are none", () => {
    const text = formatText(items());
    expect(text).toContain("4 feedback items, oldest first");
    expect(text).toContain(`${IDS.first}  2026-11-28T09:00:00.000Z  problem`);
    expect(text).toContain(`  reporter: ${reporterReference(SAM.id)}`);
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

  it("keeps an emoji's zero-width joiner", () => {
    expect(printable("👩\u200D💻", true)).toBe("👩\u200D💻");
    expect(printable("a\u200Bb")).toBe("a\\u{200B}b");
  });
});

describe("formatJson", () => {
  it("writes one object a line that decodes to the stored fields, with nothing unsafe raw", () => {
    const items = readFeedback(file, { kind: "all" });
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
  it("takes the file, and reads everything as text by default", () => {
    expect(parseFeedbackArgs(["app.sqlite"])).toEqual({
      file: "app.sqlite",
      since: { kind: "all" },
      json: false,
    });
  });

  it.each([
    ["2026-11-28", Date.UTC(2026, 10, 28)],
    ["2026-11-28T09:30Z", Date.UTC(2026, 10, 28, 9, 30)],
    ["2026-11-28T09:30:15.250+11:00", Date.UTC(2026, 10, 27, 22, 30, 15, 250)],
  ])("--since %s is a time", (value, at) => {
    expect(parseFeedbackArgs(["app.sqlite", "--since", value, "--json"])).toEqual({
      file: "app.sqlite",
      since: { kind: "time", at },
      json: true,
    });
  });

  it("--since an id", () => {
    expect(parseFeedbackArgs(["app.sqlite", `--since=${IDS.first}`]).since).toEqual({
      kind: "id",
      id: IDS.first,
    });
  });

  it.each(["yesterday", "2026-11-28T09:30", "2026-13-45", "12345", ""])(
    "refuses --since %j",
    (value) => {
      expect(() => parseFeedbackArgs(["app.sqlite", "--since", value])).toThrow("--since takes");
    },
  );

  it("needs exactly one file", () => {
    expect(() => parseFeedbackArgs([])).toThrow("expected one database file");
    expect(() => parseFeedbackArgs(["a.sqlite", "b.sqlite"])).toThrow("expected one database file");
  });
});
