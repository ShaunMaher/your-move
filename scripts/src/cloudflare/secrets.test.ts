import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSecrets } from "./secrets.js";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "secrets-test-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const write = (file: string, text: string, mode = 0o600) => {
  writeFileSync(join(directory, file), text);
  chmodSync(join(directory, file), mode);
};

describe("readSecrets", () => {
  it("reads the app's secrets by their Docker names, trimming one newline, and names the rest", () => {
    write("app_secret", "one\n\n");
    write("gmail_client_id", "two\r\n");
    write("tunnel_token", "not the app's\n");
    expect(readSecrets(directory)).toEqual({
      secrets: { APP_SECRET: "one\n", GMAIL_CLIENT_ID: "two" },
      ignored: ["tunnel_token"],
    });
  });

  it("refuses a file others can read, an empty one and a directory, without any value", () => {
    write("app_secret", "hunter2", 0o640);
    expect(() => readSecrets(directory)).toThrow("app_secret can be read by others");
    write("app_secret", "\n");
    expect(() => readSecrets(directory)).toThrow("app_secret is empty");
    rmSync(join(directory, "app_secret"));
    mkdirSync(join(directory, "app_secret"));
    expect(() => readSecrets(directory)).toThrow("app_secret isn't a regular file");
  });
});
