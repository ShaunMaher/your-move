/**
 * `pnpm ops:feedback <sqlite-file> [--since <ISO time | feedback id>] [--json]`: prints the
 * feedback players sent (docs/spec/09-operations.md §1.2, alpha A28) from a copy of the Node
 * server's database, oldest first. Read-only: it opens the file immutable, writes nothing, logs
 * nothing and fetches nothing.
 */
import { resolve } from "node:path";

import { parseFeedbackArgs } from "../feedback/cli.js";
import { formatJson, formatText, readFeedback } from "../feedback/export.js";
import { run } from "./cli.js";

run("ops:feedback", () => {
  const args = parseFeedbackArgs(process.argv.slice(2));
  // pnpm runs scripts from the repository root: a relative path is the caller's (INIT_CWD).
  const file = resolve(process.env["INIT_CWD"] ?? process.cwd(), args.file);
  const items = readFeedback(file, args.since);
  process.stdout.write(args.json ? formatJson(items) : formatText(items));
  return Promise.resolve();
});
