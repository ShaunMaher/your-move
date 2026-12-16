/**
 * The check after a Workers deploy (docs/spec/09-operations.md §6): that the hostname serves this
 * build, through the static assets and the Worker, with the security headers and a database that
 * answers. A new hostname or version takes a while to reach every location, and a location may still
 * answer with the version before it, so it takes several good rounds in a row, within a time limit.
 * Problems name paths, never the hostname.
 */
import { randomBytes } from "node:crypto";

import { securityHeaders } from "@your-move/server";

import { BUILD_ID_PATH, STATIC_HEADERS } from "./build.js";

export interface SmokeOptions {
  /** `PUBLIC_URL`. */
  readonly origin: string;
  /** The build that should be there (build.ts). */
  readonly buildId: string;
  readonly fetch: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
  /** How many rounds in a row must pass. */
  readonly rounds?: number;
  readonly delayMs?: number;
  /** No round starts later than this after the first. */
  readonly limitMs?: number;
  /** A clock in milliseconds. */
  readonly now?: () => number;
}

const REQUEST_TIMEOUT_MS = 10_000;

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

interface Check {
  readonly path: string;
  readonly cookie?: string;
  readonly status: number;
  /** The start of the `Content-Type`. */
  readonly type?: string;
  /** What else is wrong with the answer, or null. */
  readonly also?: (answer: Answer) => string | null;
}

function json(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function checks(buildId: string): readonly Check[] {
  const uncached = ({ headers }: Answer): string | null =>
    headers.get("Cache-Control") === "no-store" ? null : "isn't Cache-Control: no-store";
  return [
    {
      path: BUILD_ID_PATH,
      status: 200,
      also: ({ text }) => (text.trim() === buildId ? null : "is another build's"),
    },
    { path: "/", status: 200, type: "text/html" },
    {
      path: "/api/health",
      status: 200,
      type: "application/json",
      also: (answer) => (json(answer.text)["ok"] === true ? uncached(answer) : "isn't healthy"),
    },
    {
      path: "/api/v1/config",
      status: 200,
      type: "application/json",
      also: (answer) =>
        typeof json(answer.text)["appName"] === "string" ? uncached(answer) : "has no appName",
    },
    // A session nobody holds: the 401 comes from looking it up in the database.
    {
      path: "/api/v1/me",
      cookie: `__Host-sid=${randomBytes(32).toString("base64url")}`,
      status: 401,
      type: "application/json",
    },
    {
      path: "/manifest.webmanifest",
      status: 200,
      type: "application/manifest+json",
      also: ({ text }) => (typeof json(text)["name"] === "string" ? null : "has no name"),
    },
    // A missing asset is never the shell, which would be cached for a year (findings.md F-18).
    { path: "/assets/missing.js", status: 404 },
  ];
}

async function problemWith(check: Check, options: SmokeOptions): Promise<string | null> {
  let answer: Answer;
  try {
    const response = await options.fetch(new URL(check.path, options.origin), {
      headers: check.cookie === undefined ? {} : { Cookie: check.cookie },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    answer = { status: response.status, headers: response.headers, text: await response.text() };
  } catch (error) {
    // The message may carry the hostname; the code or the class doesn't.
    const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : null;
    const code = typeof cause?.code === "string" ? cause.code : (error as Error).name;
    return `no answer (${code})`;
  }
  if (answer.status !== check.status) {
    return `answered ${String(answer.status)}, not ${String(check.status)}`;
  }
  if (check.type !== undefined && !answer.headers.get("Content-Type")?.startsWith(check.type)) {
    return `isn't ${check.type}`;
  }
  for (const [name, value] of Object.entries(securityHeaders(STATIC_HEADERS))) {
    if (answer.headers.get(name) !== value) return `has the wrong ${name} header`;
  }
  return check.also?.(answer) ?? null;
}

/** Repeats the checks until enough rounds pass; throws the last round's problems if they never do. */
export async function smoke(options: SmokeOptions): Promise<void> {
  const {
    rounds = 3,
    delayMs = 10_000,
    limitMs = 300_000,
    now = () => performance.now(),
  } = options;
  const all = checks(options.buildId);
  const start = now();
  let waiting = false;
  let last: readonly string[] = [];
  for (let passed = 0; ;) {
    const results = await Promise.all(all.map((check) => problemWith(check, options)));
    const problems = all.flatMap((check, index) => {
      const problem = results[index] ?? null;
      return problem === null ? [] : [`  - ${check.path} ${problem}`];
    });
    passed = problems.length === 0 ? passed + 1 : 0;
    if (passed >= rounds) {
      options.log(`smoke check: ${String(all.length)} paths answer as this build should`);
      return;
    }
    if (problems.length > 0) last = problems;
    if (now() - start + delayMs > limitMs) {
      throw new Error(`the smoke check failed:\n${last.join("\n")}${hint(last)}`);
    }
    if (problems.length > 0 && !waiting) {
      waiting = true;
      options.log(`smoke check: not there yet:\n${problems.join("\n")}`);
    }
    await options.sleep(delayMs);
  }
}

/** A new name that was looked up before it existed is remembered as missing for a while. */
function hint(problems: readonly string[]): string {
  return problems.some((problem) => problem.includes("(ENOTFOUND)"))
    ? "\nThe hostname isn't known here. After a first deploy that can last half an hour: resolvers remember that a name didn't exist. The deploy itself is done; run pnpm cf:smoke later."
    : "";
}
