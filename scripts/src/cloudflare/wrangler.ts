/**
 * Runs wrangler for the deployment commands (docs/spec/09-operations.md §3, §6). Its output is
 * collected, never passed straight through: wrangler prints the Worker's variables (addresses, the
 * hostname) and the ids it deploys to, and a public project's CI logs are public.
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { DeploySettings } from "./settings.js";

export interface WranglerRun {
  readonly ok: boolean;
  /** Standard output alone, for `--json` commands. */
  readonly stdout: string;
  /** Standard output and error, without colours. */
  readonly output: string;
}

/** Runs wrangler with these arguments; `input` is what it reads from {@link INPUT_FILE}. */
export type Wrangler = (args: readonly string[], input?: string) => WranglerRun;

/** The path that names a command's own input to wrangler. */
export const INPUT_FILE = "/dev/stdin";

/**
 * An open file holding `input` that has no name any more, so nothing is left behind however this
 * process ends. (A pipe won't do: Node's are sockets, which `/dev/stdin` can't open.)
 */
function unnamedFile(input: string): number {
  const directory = mkdtempSync(join(tmpdir(), "workers-input-"));
  try {
    const file = openSync(join(directory, "input"), "wx+", 0o600);
    rmSync(directory, { recursive: true, force: true });
    // At a position, so the offset a reader may share stays at the start.
    writeSync(file, input, 0, "utf8");
    return file;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Wrangler as a child process: `WRANGLER_BIN` (the deploy jobs' carried copy), or the one the
 * workspace installed. It inherits the environment, so it finds `CLOUDFLARE_API_TOKEN` or the
 * operator's `wrangler login` itself; standard input is never a terminal, so it never asks.
 */
export function wranglerProcess(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Wrangler {
  const bin =
    env["WRANGLER_BIN"] ?? join(root, "apps/worker/node_modules/wrangler/bin/wrangler.js");
  return (args, input) => {
    const file = input === undefined ? null : unnamedFile(input);
    const run = spawnSync(process.execPath, [bin, ...args], {
      encoding: "utf8",
      env: { ...env, WRANGLER_SEND_METRICS: "false", FORCE_COLOR: "0" },
      stdio: [file ?? "ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    if (file !== null) closeSync(file);
    if (run.error !== undefined) throw run.error;
    return {
      ok: run.status === 0,
      stdout: run.stdout,
      output: stripVTControlCharacters(run.stdout + run.stderr),
    };
  };
}

/** Takes the deployment's ids, hostname and variables out of wrangler's output. */
export function redactor(settings: DeploySettings): (text: string) => string {
  const values = [
    ["account id", settings.accountId],
    ["database id", settings.databaseId],
    ["hostname", settings.hostname],
    ...Object.entries(settings.vars),
  ]
    // A short value ("13", "true") says nothing and would riddle the text with replacements.
    .filter((entry): entry is [string, string] => (entry[1] ?? "").length >= 6)
    // The longest first, so a value inside another doesn't leave the rest of it behind.
    .sort(([, a], [, b]) => b.length - a.length);
  return (text) =>
    values.reduce(
      (result, [name, value]) => result.replaceAll(value, `<${name}>`),
      // The list of bindings, where wrangler cuts long values short.
      text.replace(/^(\s*env\.[A-Z0-9_]+ )\(".*"\)/gmu, "$1(set)"),
    );
}
