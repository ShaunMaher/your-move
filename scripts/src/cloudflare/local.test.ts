import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, beforeEach, expect, it } from "vitest";

import { localWorker } from "./local.js";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "local-test-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const answers = async (origin: string): Promise<boolean> => {
  try {
    await fetch(origin);
    return true;
  } catch {
    return false;
  }
};

it("runs wrangler dev with the stand-in secrets and no credential, and ends all of it", async () => {
  // A stand-in wrangler whose server is a child of its own, as workerd is.
  const bin = join(directory, "wrangler.cjs");
  writeFileSync(
    bin,
    `const port = process.argv[process.argv.indexOf("--port") + 1];
     console.log("\\u001b[31mnames\\u001b[0m", Object.keys(process.env).filter((name) => name.startsWith("CLOUDFLARE")));
     require("node:child_process").spawn(process.execPath, ["-e",
       "require('node:http').createServer((q, r) => r.end()).listen(" + port + ", '127.0.0.1')"], { stdio: "inherit" });`,
  );
  const start = localWorker("/nowhere", {
    ...process.env,
    WRANGLER_BIN: bin,
    CLOUDFLARE_API_TOKEN: "hunter2",
  });
  const config = join(directory, "wrangler.json");
  const local = await start({ config, persistTo: directory, secrets: { APP_SECRET: "c3RhbmQ=" } });
  try {
    for (let i = 0; i < 200 && !(await answers(local.origin)); i++) await sleep(50);
    expect(await answers(local.origin)).toBe(true);
    const secrets = join(directory, ".dev.vars");
    expect(readFileSync(secrets, "utf8")).toBe("APP_SECRET='c3RhbmQ='\n");
    expect(statSync(secrets).mode & 0o077).toBe(0);
    expect(local.output()).toContain("names []");
  } finally {
    await local.stop();
  }
  expect(await answers(local.origin)).toBe(false);
});
