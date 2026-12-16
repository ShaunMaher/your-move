/**
 * What of wrangler's output may be shown (docs/spec/08-security.md §6). Wrangler prints the Worker's
 * variables, the ids it deploys to, the old values of whatever was changed in the dashboard and, on
 * a permission error, the account's name and its owner's address. A public project's job logs are
 * public, so CI shows only what {@link publicSummary} picks out; an operator sees the rest, redacted.
 */
import type { DeploySettings } from "./settings.js";

const EMAIL_ADDRESS = /[^\s"'<>()\\,;:@]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/giu;

/** Takes the deployment's ids, hostname and variables, and any email address, out of a text. */
export function redactor(settings: DeploySettings): (text: string) => string {
  const values = [
    ["account id", settings.accountId],
    ["database id", settings.databaseId],
    ["hostname", settings.hostname],
    ...Object.entries(settings.vars),
  ]
    // A short value ("13", "true") says nothing and would riddle the text with replacements.
    .filter((entry): entry is [string, string] => (entry[1] ?? "").length >= 6)
    // As it is, and as it is inside a JSON string.
    .flatMap(([name, value]): [string, string][] => [
      [name, value],
      [name, JSON.stringify(value).slice(1, -1)],
    ])
    // The longest first, so a value inside another doesn't leave the rest of it behind.
    .sort(([, a], [, b]) => b.length - a.length);
  return (text) =>
    values
      .reduce(
        (result, [name, value]) => result.replaceAll(value, `<${name}>`),
        // The list of bindings, where wrangler cuts long values short.
        text.replace(/^(\s*env\.[A-Z0-9_]+ )\(".*"\)/gmu, "$1(set)"),
      )
      .replace(EMAIL_ADDRESS, "<email address>");
}

/** The lines of wrangler's output that can't hold anything private, each in a fixed form. */
const PUBLIC: readonly RegExp[] = [
  /\b\d{4}_[a-z0-9_]+\.sql\b/gu,
  /\bTotal Upload: [\d.]+ [KM]iB \/ gzip: [\d.]+ [KM]iB/gu,
  /\bWorker Startup Time: \d+ ms/gu,
  /\bCurrent Version ID: [0-9a-f-]{36}/gu,
  /\bNo migrations to apply\b/gu,
];
/** An API error's message and code: the message is Cloudflare's, so it is redacted as well. */
const API_ERROR = /^.*\[code: \d+\].*$/gmu;

/** The allow-listed parts of a (redacted) output, each once. */
export function publicSummary(redacted: string): string {
  const found = [...PUBLIC, API_ERROR].flatMap((pattern) =>
    [...redacted.matchAll(pattern)].map(([text]) => text.trim()),
  );
  return found.length === 0
    ? "  (wrangler's output isn't shown in CI: run the command by hand to see it)"
    : [...new Set(found)].map((line) => `  ${line}`).join("\n");
}
