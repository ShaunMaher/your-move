/**
 * The secrets given with a deploy (`--secrets-dir`, docs/spec/09-operations.md §3): a directory
 * with one file per secret, named like the Docker secrets (`app_secret`, `gmail_client_id`, …) and
 * readable by its owner only. Values go to wrangler on its standard input: never on a command line,
 * in a file that has a name, or in output.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { SECRET_VARIABLES } from "@your-move/server";

import type { SecretName } from "./settings.js";

export type Secrets = Readonly<Partial<Record<SecretName, string>>>;

/** Reads the directory. `ignored` are the files that name no secret of the app. */
export function readSecrets(directory: string): {
  readonly secrets: Secrets;
  readonly ignored: readonly string[];
} {
  const byFile = new Map(SECRET_VARIABLES.map((name) => [name.toLowerCase(), name]));
  const secrets: Partial<Record<SecretName, string>> = {};
  const ignored: string[] = [];
  for (const file of readdirSync(directory).sort()) {
    const name = byFile.get(file);
    if (name === undefined) {
      ignored.push(file);
      continue;
    }
    const path = join(directory, file);
    const stats = statSync(path);
    if (!stats.isFile()) throw new Error(`--secrets-dir: ${file} isn't a regular file`);
    if ((stats.mode & 0o077) !== 0) {
      throw new Error(`--secrets-dir: ${file} can be read by others: chmod 600 it`);
    }
    // Exactly one trailing newline is trimmed, as Node does for `*_FILE` (09 §1).
    const value = readFileSync(path, "utf8").replace(/\r?\n$/u, "");
    if (value === "") throw new Error(`--secrets-dir: ${file} is empty`);
    secrets[name] = value;
  }
  return { secrets, ignored };
}
