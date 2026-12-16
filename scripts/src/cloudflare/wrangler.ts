/**
 * Runs wrangler for the deployment commands (docs/spec/09-operations.md §3, §6). Its output is
 * collected, never passed straight through (output.ts says what may be shown).
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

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

/** `WRANGLER_BIN` (the deploy jobs' carried copy), or the one the workspace installed. */
export function wranglerBin(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  return env["WRANGLER_BIN"] ?? join(root, "apps/worker/node_modules/wrangler/bin/wrangler.js");
}

/**
 * Wrangler as a child process. It inherits the environment, so it finds `CLOUDFLARE_API_TOKEN` or the
 * operator's `wrangler login` itself; standard input is never a terminal, so it never asks.
 */
export function wranglerProcess(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Wrangler {
  const bin = wranglerBin(root, env);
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
