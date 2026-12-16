import { describe, expect, it } from "vitest";

import { publicSummary, redactor } from "./output.js";
import { ACCOUNT_ID, DATABASE_ID, testSettings } from "./test-support.js";

const redact = redactor(
  testSettings({ PRIVACY_RETENTION: "Logs are kept for 7 days.", MIN_AGE: "13" }),
);

describe("redactor", () => {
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

  it("takes out values inside JSON, and addresses it doesn't know", () => {
    const line = `-  "EMAIL_FROM": ${JSON.stringify('"Games" <no-reply@example.org>')}, "ADMIN_EMAILS": "old.admin+x@mail.example.com"`;
    expect(redact(line)).toBe('-  "EMAIL_FROM": "<EMAIL_FROM>", "ADMIN_EMAILS": "<email address>"');
  });
});

describe("publicSummary", () => {
  it("shows only what can't be private", () => {
    const output = [
      "Your Worker was last edited in the dashboard:",
      '-   "SOMETHING": "https://old.example.org"',
      "│ 0001_init.sql │ done │",
      "│ 0001_init.sql │ done again │",
      "Total Upload: 2041.50 KiB / gzip: 401.22 KiB",
      "Worker Startup Time: 41 ms",
      "  old.example.org (custom domain)",
      "Current Version ID: 00000000-0000-4000-8000-000000000001",
    ].join("\n");
    expect(publicSummary(output).split("\n")).toEqual([
      "  0001_init.sql",
      "  Total Upload: 2041.50 KiB / gzip: 401.22 KiB",
      "  Worker Startup Time: 41 ms",
      "  Current Version ID: 00000000-0000-4000-8000-000000000001",
    ]);
  });

  it("shows an API error, but not whose account it is", () => {
    const output = [
      "A request to the Cloudflare API failed.",
      "  Authentication error [code: 10000]",
      "Account name: Someone's Account",
      "│ Someone's Account │ <account id> │",
    ].join("\n");
    expect(publicSummary(output)).toBe("  Authentication error [code: 10000]");
  });

  it("says so when there is nothing it may show", () => {
    expect(publicSummary("old.example.org")).toMatch(/isn't shown in CI/u);
  });
});
