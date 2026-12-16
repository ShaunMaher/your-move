import { readFileSync } from "node:fs";

import { SECRET_VARIABLES } from "@your-move/server";
import { describe, expect, it } from "vitest";

import { APP_VARIABLES, OTHER_VARIABLES, readSettings, SettingsError } from "./settings.js";
import { ACCOUNT_ID, DATABASE_ID, INSTALLED, SETTINGS_ENV, testSettings } from "./test-support.js";

function issues(env: Readonly<Record<string, string | undefined>>, exact = true): string[] {
  try {
    readSettings(env, { installed: INSTALLED, exact });
  } catch (error) {
    if (error instanceof SettingsError) return [...error.issues];
    throw error;
  }
  return [];
}

describe("readSettings", () => {
  it("reads the target and the app's variables, and derives the custom domain", () => {
    const settings = testSettings({ LIMIT_WRITES_USER_MINUTE: "100", APP_NAME: "" });
    expect(settings).toMatchObject({
      accountId: ACCOUNT_ID,
      workerName: "example-beta",
      databaseName: "example-beta-db",
      databaseId: DATABASE_ID,
      hostname: "beta.example.org",
    });
    // Only the app's variables reach the Worker, and an empty one is unset.
    expect(Object.keys(settings.vars).sort()).toEqual([
      "EMAIL_FROM",
      "EMAIL_PROVIDER",
      "GMAIL_SENDER",
      "LIMIT_WRITES_USER_MINUTE",
      "OPERATOR_CONTACT",
      "PUBLIC_URL",
    ]);
  });

  it("names every missing variable at once", () => {
    const text = issues({}, false).join("\n");
    // GMAIL_SENDER only once EMAIL_PROVIDER names gmail.
    const { GMAIL_SENDER, ...always } = SETTINGS_ENV;
    expect(GMAIL_SENDER).toBeDefined();
    for (const name of Object.keys(always)) expect(text).toContain(`${name}: is required`);
  });

  it("names the missing token along with the rest, where there is no other sign-in", () => {
    expect(() =>
      readSettings({}, { installed: INSTALLED, exact: true, tokenMissing: true }),
    ).toThrow(/CLOUDFLARE_API_TOKEN: is required in CI[^]*WORKER_NAME: is required/u);
  });

  it.each([
    ["CLOUDFLARE_ACCOUNT_ID", "0123456789ABCDEF0123456789ABCDEF"],
    ["CLOUDFLARE_ACCOUNT_ID", "0123"],
    ["WORKER_NAME", "Your Worker"],
    ["WORKER_NAME", "-beta"],
    ["WORKER_NAME", "a\nb"],
    ["D1_DATABASE", "--remote"],
    ["D1_DATABASE_ID", "local-placeholder"],
    ["PUBLIC_URL", "http://beta.example.org"],
    ["PUBLIC_URL", "http://localhost:8787"],
    ["PUBLIC_URL", "https://beta.example.org:8443"],
    ["PUBLIC_URL", "https://beta.example.org/app"],
    ["PUBLIC_URL", "https://192.0.2.1"],
    ["PUBLIC_URL", "https://localhost"],
    ["PUBLIC_URL", "https://*.example.org"],
    // The server's own rules, before anything is deployed.
    ["EMAIL_PROVIDER", "smtp"],
    // These have no sender on Workers yet: the app would deploy and send nothing.
    ["EMAIL_PROVIDER", "resend"],
    ["EMAIL_PROVIDER", "cloudflare"],
    ["EMAIL_FROM", "nobody-here"],
    ["MIN_AGE", "5"],
    ["ENABLED_GAMES", "missing"],
    ["LIMIT_NO_SUCH_LIMIT", "5"],
    ["GAMES_MISSING_KEY", "x"],
  ])("refuses %s=%j, naming it and not quoting it", (name, value) => {
    const found = issues({ ...SETTINGS_ENV, [name]: value });
    expect(found.join("\n")).toContain(name);
    // These two name one of a fixed list, which says what is wrong.
    if (name !== "ENABLED_GAMES" && name !== "EMAIL_PROVIDER")
      expect(found.join("\n")).not.toContain(value);
  });

  it("refuses a secret as a setting, from a file or the environment, without its value", () => {
    for (const exact of [true, false]) {
      const found = issues({ ...SETTINGS_ENV, APP_SECRET: "hunter2hunter2" }, exact);
      expect(found).toEqual([expect.stringMatching(/^APP_SECRET: is a secret/u)]);
    }
  });

  it("refuses an unknown name in a settings file, and ignores it in the environment", () => {
    const env = { ...SETTINGS_ENV, APP_NAEM: "x" };
    expect(issues(env)).toEqual(["APP_NAEM: not a setting of a Workers deployment"]);
    expect(issues(env, false)).toEqual([]);
  });

  it.each([
    [{}, []],
    [{ VAPID_SUBJECT: "mailto:ops@example.org" }, ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]],
  ])("knows the secrets %j needs", (env, more) => {
    expect(testSettings(env as Record<string, string>).requiredSecrets).toEqual([
      ...["APP_SECRET", "GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"],
      ...more,
    ]);
  });

  it("sorts every variable of .env.example into a setting, a secret or neither", () => {
    const example = readFileSync(new URL("../../../.env.example", import.meta.url), "utf8");
    const names = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gmu)]
      .map((match) => match[1] ?? "")
      .filter((name) => !name.startsWith("LIMIT_"));
    expect(names.sort()).toEqual(
      [...APP_VARIABLES, ...OTHER_VARIABLES, ...SECRET_VARIABLES].sort(),
    );
  });
});
