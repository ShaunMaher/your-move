import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCOUNT_ID, DATABASE_ID, testSettings } from "./test-support.js";
import { INPUT_FILE, redactor, wranglerProcess } from "./wrangler.js";

describe("redactor", () => {
  const settings = testSettings({ PRIVACY_RETENTION: "Logs are kept for 7 days.", MIN_AGE: "13" });
  const redact = redactor(settings);

  it("takes out the ids, the hostname and the variables", () => {
    const text = redact(
      `account ${ACCOUNT_ID}, database (${DATABASE_ID}), https://beta.example.org/x, beta.example.org, ops@example.org, 13 migrations`,
    );
    expect(text).toBe(
      "account <account id>, database (<database id>), <PUBLIC_URL>/x, <hostname>, <OPERATOR_CONTACT>, 13 migrations",
    );
  });

  it("takes out binding values wrangler has cut short", () => {
    const line = '  env.PRIVACY_RETENTION ("Logs are kept f...")      Environment Variable';
    expect(redact(line)).toBe("  env.PRIVACY_RETENTION (set)      Environment Variable");
  });
});

describe("wranglerProcess", () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "wrangler-test-"));
    vi.stubEnv("TMPDIR", directory);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  /** A stand-in wrangler running this script. */
  const standIn = (script: string) => {
    const file = join(directory, "wrangler.cjs");
    writeFileSync(file, script);
    return wranglerProcess("/nowhere", { ...process.env, WRANGLER_BIN: file });
  };

  it("collects output without colours, and reports failure", () => {
    const run = standIn(
      'console.log("out"); console.error("\\u001b[31merr\\u001b[0m"); process.exit(3)',
    );
    expect(run([])).toEqual({ ok: false, stdout: "out\n", output: "out\nerr\n" });
  });

  it("gives it the input as a file to read, which is gone by then", () => {
    const run = standIn(
      `const fs = require("node:fs");
       const argv = process.argv.slice(2);
       console.log(JSON.stringify({ argv, input: fs.readFileSync(argv[1], "utf8"), tty: process.stdin.isTTY === true, left: fs.readdirSync(${JSON.stringify(directory)}) }))`,
    );
    const { ok, stdout } = run(["--secrets-file", INPUT_FILE], '{"APP_SECRET":"hunter2"}');
    expect(ok).toBe(true);
    expect(JSON.parse(stdout)).toEqual({
      argv: ["--secrets-file", INPUT_FILE],
      input: '{"APP_SECRET":"hunter2"}',
      tty: false,
      left: ["wrangler.cjs"],
    });
    expect(readdirSync(directory)).toEqual(["wrangler.cjs"]);
  });
});
