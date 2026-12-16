/**
 * What the Cloudflare account already has, asked before a deployment changes anything
 * (docs/spec/09-operations.md §3): which Worker holds the hostname, whether the Worker is ours, and
 * which database an id belongs to. Wrangler has no command for the first, and without a terminal it
 * replaces whatever it finds, so this asks Cloudflare's API itself: lookups only, never a change.
 *
 * The credential comes from wrangler's own `auth token` command, which answers for an API token and
 * for a `wrangler login` alike (and renews the latter), so nothing here reads wrangler's files. It
 * stays in memory and goes nowhere but the API.
 */
import { z } from "zod";

import { DATABASE_BINDING } from "./config.js";
import { redactor } from "./output.js";
import type { DeploySettings } from "./settings.js";
import type { Wrangler } from "./wrangler.js";

const API = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 30_000;

export interface Account {
  /** The Worker whose custom domain the hostname is, or null. */
  hostnameHolder(): Promise<string | null>;
  /** The Worker as deployed, or null when there is none by that name. */
  worker(): Promise<DeployedWorker | null>;
  /** The name of the database the configured id belongs to. */
  databaseName(): Promise<string>;
}

export interface DeployedWorker {
  /** The id of the database bound as `DB`, or null. */
  readonly databaseId: string | null;
  /** The names of its secrets. */
  readonly secrets: readonly string[];
}

const tokenSchema = z.object({ type: z.enum(["oauth", "api_token"]), token: z.string().min(1) });

const envelopeSchema = z.object({
  success: z.boolean(),
  // Some endpoints (the custom domains) answer `null` here when there are none.
  errors: z.array(z.object({ code: z.number(), message: z.string() })).nullish(),
  result: z.unknown(),
});
const domainsSchema = z.array(z.object({ hostname: z.string(), service: z.string() }));
const databaseSchema = z.object({ name: z.string() });
const workerSchema = z.object({
  bindings: z.array(
    z.object({
      type: z.string(),
      name: z.string(),
      // A D1 binding's id; Cloudflare's documentation has both spellings.
      id: z.string().optional(),
      database_id: z.string().optional(),
    }),
  ),
});

/** Cloudflare's codes for "no such Worker". */
const NO_SUCH_WORKER: readonly number[] = [10007, 10090];

class ApiError extends Error {
  override readonly name = "ApiError";
  readonly codes: readonly number[];

  constructor(message: string, codes: readonly number[]) {
    super(message);
    this.codes = codes;
  }
}

/** The bearer token wrangler itself would use. Never puts its output in an error. */
function signIn(wrangler: Wrangler): string {
  const run = wrangler(["auth", "token", "--json"]);
  if (!run.ok) {
    throw new Error("not signed in to Cloudflare: run wrangler login, or set CLOUDFLARE_API_TOKEN");
  }
  let answer: unknown;
  try {
    answer = JSON.parse(run.stdout);
  } catch {
    answer = null;
  }
  const parsed = tokenSchema.safeParse(answer);
  if (!parsed.success) {
    throw new Error("wrangler is signed in with neither an API token nor wrangler login");
  }
  return parsed.data.token;
}

/**
 * Where the API is: Cloudflare's, or a stand-in on this machine given to wrangler the same way, for
 * rehearsals. Nothing else may receive the token.
 */
function apiBase(env: Readonly<Record<string, string | undefined>>): string {
  const given = env["CLOUDFLARE_API_BASE_URL"];
  if (given === undefined || given === "" || given === API) return API;
  if (/^http:\/\/127\.0\.0\.1:\d+$/u.test(given)) return given;
  throw new Error("CLOUDFLARE_API_BASE_URL may only name a stand-in on 127.0.0.1");
}

export function cloudflareAccount(
  settings: DeploySettings,
  wrangler: Wrangler,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
): Account {
  const base = apiBase(env);
  const redact = redactor(settings);
  let token: string | undefined;

  async function get<T>(what: string, path: string, schema: z.ZodType<T>): Promise<T> {
    token ??= signIn(wrangler);
    let status: number;
    let body: unknown;
    try {
      const response = await fetchImpl(`${base}/accounts/${settings.accountId}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      body = await response.json();
    } catch (error) {
      throw new Error(`${what}: no usable answer from Cloudflare (${(error as Error).name})`, {
        cause: error,
      });
    }
    const envelope = envelopeSchema.safeParse(body);
    const errors = envelope.data?.errors ?? [];
    if (envelope.data?.success !== true) {
      const said = errors.map(({ code, message }) => `${redact(message)} [code: ${String(code)}]`);
      throw new ApiError(
        `${what}: Cloudflare answered ${String(status)}${said.length > 0 ? `: ${said.join("; ")}` : ""}`,
        errors.map(({ code }) => code),
      );
    }
    const result = schema.safeParse(envelope.data.result);
    if (!result.success) throw new Error(`${what}: Cloudflare's answer has an unknown form`);
    return result.data;
  }

  return {
    async hostnameHolder() {
      const domains = await get(
        "looking up the hostname",
        `/workers/domains?hostname=${encodeURIComponent(settings.hostname)}`,
        domainsSchema,
      );
      return domains.find((domain) => domain.hostname === settings.hostname)?.service ?? null;
    },
    async worker() {
      try {
        const { bindings } = await get(
          "looking up the Worker",
          `/workers/scripts/${encodeURIComponent(settings.workerName)}/settings`,
          workerSchema,
        );
        const database = bindings.find(
          (binding) => binding.type === "d1" && binding.name === DATABASE_BINDING,
        );
        return {
          databaseId: database?.id ?? database?.database_id ?? null,
          secrets: bindings.flatMap(({ type, name }) => (type === "secret_text" ? [name] : [])),
        };
      } catch (error) {
        if (error instanceof ApiError && error.codes.some((code) => NO_SUCH_WORKER.includes(code)))
          return null;
        throw error;
      }
    },
    async databaseName() {
      const database = await get(
        "looking up the database",
        `/d1/database/${encodeURIComponent(settings.databaseId)}`,
        databaseSchema,
      );
      return database.name;
    },
  };
}
