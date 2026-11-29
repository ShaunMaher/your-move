/**
 * `pnpm ops:feedback <sqlite-file> --reporter-key-file <path> [--since <ISO time | feedback id>]
 * [--json]`: prints the feedback players sent (docs/spec/09-operations.md §1.2, alpha A28) from a
 * fresh copy of the Node server's database, oldest first, senders referenced under the operator's
 * key. Read-only: it opens the file immutable, writes nothing, logs nothing and fetches nothing.
 */
import { resolve } from "node:path";

import { parseFeedbackArgs } from "../feedback/cli.js";
import { formatJson, formatText, readFeedback, walWarning } from "../feedback/export.js";
import { readReporterKey } from "../feedback/key.js";
import { run } from "./cli.js";

run("ops:feedback", () => {
  const args = parseFeedbackArgs(process.argv.slice(2), process.env);
  // pnpm runs scripts from the repository root: a relative path is the caller's (INIT_CWD).
  const here = process.env["INIT_CWD"] ?? process.cwd();
  const file = resolve(here, args.file);
  const key = readReporterKey(resolve(here, args.keyFile));
  const warning = walWarning(file);
  if (warning !== null) process.stderr.write(`ops:feedback: ${warning}\n`);
  const items = readFeedback(file, args.since, key);
  process.stdout.write(args.json ? formatJson(items) : formatText(items));
  return Promise.resolve();
});
