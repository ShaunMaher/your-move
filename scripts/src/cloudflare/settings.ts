/**
 * What one Workers deployment is made of, apart from its secrets (docs/spec/09-operations.md §3):
 * the account, the Worker, its database and the app's own settings. Read from a settings file or
 * the environment (CI variables) and checked before anything is sent to Cloudflare, with the
 * server's own configuration rules, since a Worker can't refuse to start. Errors name variables,
 * never values.
 */
import { ConfigError, type Installed, parseConfig, SECRET_VARIABLES } from "@your-move/server";

type Env = Readonly<Record<string, string | undefined>>;

/** The variables that say where to deploy; the rest of the settings are the app's. */
const TARGET_VARIABLES = [
  "CLOUDFLARE_ACCOUNT_ID",
  "WORKER_NAME",
  "D1_DATABASE",
  "D1_DATABASE_ID",
] as const;

/**
 * The app's non-secret variables a Worker takes (09 §1), besides `LIMIT_*` and `GAMES_<TYPE>_*`.
 * A test keeps this, {@link OTHER_VARIABLES} and the secrets equal to `.env.example`.
 */
export const APP_VARIABLES = [
  "APP_NAME",
  "APP_SHORT_NAME",
  "PUBLIC_URL",
  "OPERATOR_CONTACT",
  "PRIVACY_RETENTION",
  "SOURCE_URL",
  "MIN_AGE",
  "CHILD_PROFILES",
  "ADULT_AGE",
  "EMAIL_PROVIDER",
  "EMAIL_FROM",
  "EMAIL_DAILY_QUOTA",
  "GMAIL_SENDER",
  "VAPID_SUBJECT",
  "TURNSTILE_SITE_KEY",
  "ENABLED_GAMES",
  "DICTIONARIES_ENABLED",
  "DICTIONARY_UPLOADS",
  "DICTIONARIES_EXTRA",
  "ADMIN_EMAILS",
  "LOG_LEVEL",
] as const;

/** Variables in `.env.example` that mean nothing to a deployed Worker: Node's and the build's. */
export const OTHER_VARIABLES = [
  "TURNSTILE_ENABLED",
  "PORT",
  "DATABASE_PATH",
  "BLOB_DIR",
  "TRUST_PROXY",
  "TRUST_PROXY_HOPS",
  "TRUST_PROXY_PEERS",
  "ALLOW_ORPHAN_GAMES",
] as const;

const PREFIXED = /^(?:LIMIT|GAMES)_[A-Z0-9_]+$/u;
/** Workers Free: variables and secrets per Worker. */
const MAX_VARIABLES = 64;

export type SecretName = (typeof SECRET_VARIABLES)[number];

export interface DeploySettings {
  readonly accountId: string;
  readonly workerName: string;
  readonly databaseName: string;
  readonly databaseId: string;
  /** The custom domain: `PUBLIC_URL`'s host, the only origin the app accepts. */
  readonly hostname: string;
  /** The Worker's plain-text variables. */
  readonly vars: Readonly<Record<string, string>>;
  /** The secrets these settings need. */
  readonly requiredSecrets: readonly SecretName[];
}

export class SettingsError extends Error {
  override readonly name = "SettingsError";
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`invalid deployment settings:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.issues = issues;
  }
}

const isSecret = (name: string): name is SecretName =>
  (SECRET_VARIABLES as readonly string[]).includes(name);
const isAppVariable = (name: string): boolean =>
  (APP_VARIABLES as readonly string[]).includes(name) || PREFIXED.test(name);
const isTarget = (name: string): boolean => (TARGET_VARIABLES as readonly string[]).includes(name);

/** A well-formed stand-in for each secret, so the server's rules can check everything else. */
const PLACEHOLDER_SECRETS: Readonly<Partial<Record<SecretName, string>>> = {
  APP_SECRET: Buffer.alloc(32, 1).toString("base64"),
  EMAIL_API_KEY: "placeholder",
  GMAIL_CLIENT_ID: "placeholder",
  GMAIL_CLIENT_SECRET: "placeholder",
  GMAIL_REFRESH_TOKEN: "placeholder",
  VAPID_PUBLIC_KEY: Buffer.concat([Buffer.of(4), Buffer.alloc(64, 1)]).toString("base64url"),
  VAPID_PRIVATE_KEY: Buffer.alloc(32, 1).toString("base64url"),
};

/** The providers whose sender runs on Workers; any other would deploy and then send nothing. */
const WORKERS_EMAIL_PROVIDERS: readonly string[] = ["gmail"];

/** Well-formed stand-ins for every secret these settings need, for running without the real ones. */
export function standInSecrets({
  requiredSecrets,
}: Pick<DeploySettings, "requiredSecrets">): Readonly<Record<string, string>> {
  return Object.fromEntries(
    requiredSecrets.map((name) => [name, PLACEHOLDER_SECRETS[name] ?? "placeholder"]),
  );
}

/** The secrets a Worker with these variables can't do without. */
function secretsFor(vars: Env): SecretName[] {
  const names: SecretName[] = ["APP_SECRET"];
  const provider = vars["EMAIL_PROVIDER"];
  if (provider === "gmail") {
    names.push("GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN");
  } else if (provider === "resend" || provider === "postmark" || provider === "ses") {
    names.push("EMAIL_API_KEY");
  }
  if (vars["VAPID_SUBJECT"] !== undefined) names.push("VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY");
  return names;
}

/**
 * The server's own problems with this configuration: the variables with `secrets`, or with
 * stand-ins for those not given. Issues name variables and rules, never values (09 §1).
 */
export function configIssues(
  settings: Pick<DeploySettings, "vars" | "requiredSecrets">,
  secrets: Env,
  installed: Installed,
): readonly string[] {
  try {
    parseConfig(
      { ...settings.vars, ...standInSecrets(settings), ...secrets },
      {
        runtime: "cloudflare",
        installedGames: Object.entries(installed).map(([type, entry]) => ({
          type,
          enabledByDefault: entry.enabledByDefault,
        })),
      },
    );
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
}

/** `DICTIONARIES_ENABLED` names only dictionaries the build has; the Worker would find out late. */
export function dictionaryIssues(
  { vars }: Pick<DeploySettings, "vars">,
  built: readonly string[],
): readonly string[] {
  return (vars["DICTIONARIES_ENABLED"]?.split(",") ?? []).flatMap((id, index) =>
    built.includes(id.trim())
      ? []
      : [
          `DICTIONARIES_ENABLED: entry ${String(index + 1)} is not a built-in dictionary of this build`,
        ],
  );
}

/** The host of an origin a custom domain can serve, or null. */
function customDomain(publicUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    return null;
  }
  const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
  const domain = new RegExp(`^(?:${label}\\.)+[a-z][a-z0-9-]*[a-z0-9]$`, "u");
  return url.protocol === "https:" && url.port === "" && domain.test(url.hostname)
    ? url.hostname
    : null;
}

export interface ReadOptions {
  readonly installed: Installed;
  /**
   * The source holds settings and nothing else (a settings file), so a name that isn't one is a
   * typo. An environment is full of other names, which are ignored.
   */
  readonly exact: boolean;
  /** `CLOUDFLARE_API_TOKEN` is needed and missing: in CI, where there is no `wrangler login`. */
  readonly tokenMissing?: boolean;
}

/** Reads and checks the settings; throws {@link SettingsError} listing every problem. */
export function readSettings(
  source: Env,
  { installed, exact, tokenMissing = false }: ReadOptions,
): DeploySettings {
  const issues: string[] = [];
  if (tokenMissing) {
    issues.push('CLOUDFLARE_API_TOKEN: is required in CI (docs/deploy.md "Cloudflare Workers")');
  }
  // Empty counts as unset, as it does for the server (09 §1).
  const given = Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );

  for (const name of Object.keys(given)) {
    if (isSecret(name)) {
      issues.push(`${name}: is a secret, so it can't be a setting: give it with --secrets-dir`);
    } else if (exact && !isTarget(name) && !isAppVariable(name)) {
      issues.push(`${name}: not a setting of a Workers deployment`);
    }
  }

  const target = (name: (typeof TARGET_VARIABLES)[number], rule: RegExp, says: string): string => {
    const value = given[name];
    if (value === undefined) issues.push(`${name}: is required`);
    else if (!rule.test(value)) issues.push(`${name}: must be ${says}`);
    return value ?? "";
  };
  const accountId = target("CLOUDFLARE_ACCOUNT_ID", /^[0-9a-f]{32}$/u, "32 hexadecimal digits");
  const name = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const named = "at most 63 lower-case letters, digits and inner dashes";
  const workerName = target("WORKER_NAME", name, named);
  const databaseName = target("D1_DATABASE", name, named);
  const databaseId = target(
    "D1_DATABASE_ID",
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u,
    "a UUID in lower case",
  );

  const vars = Object.fromEntries(Object.entries(given).filter(([key]) => isAppVariable(key)));
  const requiredSecrets = secretsFor(vars);
  issues.push(...configIssues({ vars, requiredSecrets }, {}, installed));
  const provider = vars["EMAIL_PROVIDER"];
  if (provider !== undefined && !WORKERS_EMAIL_PROVIDERS.includes(provider)) {
    issues.push(
      `EMAIL_PROVIDER: this version sends email from Workers only with ${WORKERS_EMAIL_PROVIDERS.join(", ")}`,
    );
  }
  const hostname = customDomain(vars["PUBLIC_URL"] ?? "");
  if (vars["PUBLIC_URL"] !== undefined && hostname === null) {
    issues.push(
      "PUBLIC_URL: must be https on a domain name, without a port: it is the custom domain",
    );
  }
  if (Object.keys(vars).length + requiredSecrets.length > MAX_VARIABLES) {
    issues.push(`a Worker takes at most ${String(MAX_VARIABLES)} variables and secrets`);
  }

  if (issues.length > 0 || hostname === null) throw new SettingsError(issues);
  return { accountId, workerName, databaseName, databaseId, hostname, vars, requiredSecrets };
}
