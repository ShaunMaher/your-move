import { parseArgs } from "node:util";

import type { Since } from "./export.js";

export interface FeedbackArgs {
  readonly file: string;
  /** The operator's reporter key file (`--reporter-key-file`, or `FEEDBACK_REPORTER_KEY_FILE`). */
  readonly keyFile: string;
  readonly since: Since;
  readonly json: boolean;
}

/** A feedback id (04 `feedback.id`: a UUID). */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** A date, or a date and time with seconds optional and a zone required (no local-time guesses). */
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/u;

function parseSince(value: string | undefined): Since {
  if (value === undefined) return { kind: "all" };
  if (ID.test(value)) return { kind: "id", id: value };
  const at = ISO.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(at)) {
    throw new Error(
      "--since takes an ISO time (2026-11-28, or 2026-11-28T09:00:00Z with a zone) or a feedback id",
    );
  }
  return { kind: "time", at };
}

/**
 * Parses `pnpm ops:feedback <sqlite-file> --reporter-key-file <path> [--since <ISO time | feedback
 * id>] [--json]`, the key file also from `FEEDBACK_REPORTER_KEY_FILE`; throws a one-line message
 * on bad input.
 */
export function parseFeedbackArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): FeedbackArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      since: { type: "string" },
      json: { type: "boolean" },
      "reporter-key-file": { type: "string" },
    },
    allowPositionals: true,
  });
  const [file, ...rest] = positionals;
  if (file === undefined || rest.length > 0) {
    throw new Error("expected one database file: a copy of the app's SQLite database");
  }
  const keyFile = values["reporter-key-file"] ?? env["FEEDBACK_REPORTER_KEY_FILE"];
  if (keyFile === undefined || keyFile === "") {
    throw new Error(
      "the reporter key is needed: --reporter-key-file <path> or FEEDBACK_REPORTER_KEY_FILE (docs/deploy.md, Reading feedback)",
    );
  }
  return { file, keyFile, since: parseSince(values.since), json: values.json === true };
}
