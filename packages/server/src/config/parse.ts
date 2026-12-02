import { isGameType } from "@your-move/sdk";
import { ADULT_AGE_FLOOR } from "@your-move/shared";
import { z } from "zod";

import { isSendableAddress, normaliseAddress, type NormalisedEmail } from "../accounts/email.js";
import {
  emailDayCaps,
  emailDayCapLimits,
  emailWorstCasePer24h,
  RATE_LIMIT_NAMES,
} from "../auth/limits.js";
import { vapidKeyShapes } from "../push/vapid.js";
import { DEFAULT_APP_NAME } from "./defaults.js";
import { isEmailAddress, normaliseEmail, parseMailbox } from "./email.js";
import { isLocalDevUrl, LOCAL_DEV_APP_SECRET } from "./local-dev.js";

/**
 * Variables holding secrets (docs/spec/09-operations.md §1). Their values never appear in any
 * error, and on Node each may be supplied as a file through `<NAME>_FILE`.
 */
export const SECRET_VARIABLES = [
  "APP_SECRET",
  "EMAIL_API_KEY",
  "SMTP_URL",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "TURNSTILE_SECRET",
] as const;

const EMAIL_PROVIDERS = [
  "gmail",
  "smtp",
  "resend",
  "postmark",
  "ses",
  "cloudflare",
  "console",
] as const;

/**
 * The most messages a provider accepts in any 24 hours when `EMAIL_DAILY_QUOTA` is unset (09 §2):
 * known only for `gmail`, a paid Workspace user's limit.
 */
const DEFAULT_DAILY_QUOTA: Readonly<Partial<Record<(typeof EMAIL_PROVIDERS)[number], number>>> = {
  gmail: 2000,
};

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];
export type Runtime = "node" | "cloudflare";

export type EmailConfig =
  | { readonly provider: "console"; readonly from: string }
  | { readonly provider: "smtp"; readonly from: string; readonly smtpUrl: string }
  | {
      readonly provider: "gmail";
      readonly from: string;
      readonly clientId: string;
      readonly clientSecret: string;
      readonly refreshToken: string;
      readonly sender: string;
    }
  | {
      readonly provider: "resend" | "postmark" | "ses";
      readonly from: string;
      readonly apiKey: string;
    }
  | { readonly provider: "cloudflare"; readonly from: string };

/** The validated framework configuration (09 §1). Node-only variables are parsed by `apps/node`. */
export interface AppConfig {
  readonly appName: string;
  readonly appShortName: string;
  /** The canonical origin, e.g. `https://play.example.org` (no trailing slash). */
  readonly publicUrl: string;
  /** `APP_SECRET`, decoded: the root of every HKDF subkey (09 §1.1). */
  readonly appSecret: Uint8Array;
  readonly email: EmailConfig;
  readonly vapid: {
    readonly publicKey: string;
    readonly privateKey: string;
    readonly subject: string;
  } | null;
  readonly operatorContact: string;
  /** `PRIVACY_RETENTION`: the operator's retention statement for the privacy page (08 §5). */
  readonly privacyRetention: string | null;
  /** `SOURCE_URL`: where this instance's source code lives, an absolute `https:` URL (09 §1). */
  readonly sourceUrl: string | null;
  readonly minAge: number;
  /**
   * Child profiles and household links (`CHILD_PROFILES`, 06 §9): null while off, the default;
   * when on, the `ADULT_AGE` an account confirms before it manages child profiles (06 §9.2).
   */
  readonly childProfiles: { readonly adultAge: number } | null;
  readonly turnstile: { readonly siteKey: string; readonly secret: string } | null;
  /** `LIMIT_*` overrides, keyed by the name after the prefix, e.g. `DICT_TOTAL_BYTES`. */
  readonly limits: Readonly<Record<string, number>>;
  /** Game types offered for new games (`ENABLED_GAMES`, or the instance default). */
  readonly enabledGames: readonly string[];
  /** Normalised admin addresses; empty disables the Admin API. */
  readonly adminEmails: readonly NormalisedEmail[];
  /** Built-in dictionary ids offered for new games; `null` means all bundled ones. */
  readonly dictionariesEnabled: readonly string[] | null;
  readonly dictionaryUploads: boolean;
  readonly dictionariesExtra: readonly string[];
  readonly logLevel: LogLevel;
  /** `GAMES_<TYPE>_*` module config: type → key (prefix stripped) → raw value (02 §2.1 rule 8). */
  readonly gameConfig: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** An installed game type as the config parser needs it (from the generated registry). */
export interface InstalledGameType {
  readonly type: string;
  readonly enabledByDefault: boolean;
}

export interface ParseConfigOptions {
  /** `smtp` works on Node only; the `cloudflare` provider needs a Workers binding. */
  readonly runtime: Runtime;
  readonly installedGames: readonly InstalledGameType[];
}

export type Env = Readonly<Record<string, string | undefined>>;

/** Thrown when configuration is invalid. `issues` name the variable and rule, never a value. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.issues = issues;
  }
}

const DEFAULT_LIMIT_DICT_TOTAL_BYTES = 2_147_483_648;
/** `PRIVACY_RETENTION` is plain text of at most this many characters (09 §1). */
const PRIVACY_RETENTION_MAX = 1000;
const DICTIONARY_ID = /^[a-z][a-z0-9-]{1,31}$/u;
const NO_CONTROL_CHARS = /^[^\p{Cc}]+$/u;
const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/u;
const LIMIT_NAME = /^LIMIT_([A-Z][A-Z0-9_]*)$/u;
/**
 * The limits an operator may override (`LIMIT_<NAME>`, 09 §1). An unknown name refuses to start,
 * like an unknown `GAMES_<TYPE>_*`, so a typo never silently leaves a limit at its default. The
 * sign-in rate limits of 08 §4 come from the rate limiter (`auth/limits.ts`).
 */
const KNOWN_LIMITS: ReadonlySet<string> = new Set(["DICT_TOTAL_BYTES", ...RATE_LIMIT_NAMES]);
const GAMES_NAME = /^GAMES_([A-Z][A-Z0-9]*)_([A-Z0-9_]+)$/u;

function required(message = "is required") {
  return z.string({ error: message }).min(1, { error: message });
}

const text = z.string().regex(NO_CONTROL_CHARS, { error: "must not contain control characters" });

/** `SOURCE_URL` is at most this long (09 §1). */
const SOURCE_URL_MAX = 2048;

/** An absolute https URL: no credentials, no query, no fragment, so no copied token can ride along. */
function isHttpsUrl(value: string): boolean {
  if (value.length > SOURCE_URL_MAX || value.includes("?") || value.includes("#")) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

function list(value: string | undefined): string[] | null {
  if (value === undefined) return null;
  return value.split(",").map((item) => item.trim());
}

function decodeBase64(value: string): Uint8Array | null {
  if (!STRICT_BASE64.test(value)) return null;
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Every variable the framework reads, as raw strings. Unknown variables are ignored. */
/** The age an account confirms before it manages child profiles (09 §1): 18 by default. */
const DEFAULT_ADULT_AGE = 18;

/** `MIN_AGE` (09 §1): its default and its floor. */
const MIN_AGE_FLOOR = 13;

const envSchema = z.looseObject({
  APP_NAME: text.optional(),
  APP_SHORT_NAME: text.optional(),
  PUBLIC_URL: required(),
  APP_SECRET: required(),
  EMAIL_PROVIDER: z.enum(EMAIL_PROVIDERS, {
    error: `is required and must be one of ${EMAIL_PROVIDERS.join(", ")}`,
  }),
  EMAIL_FROM: required(),
  EMAIL_DAILY_QUOTA: z
    .string()
    .regex(POSITIVE_INTEGER, { error: "must be a positive whole number" })
    .optional(),
  EMAIL_API_KEY: z.string().optional(),
  SMTP_URL: z.string().optional(),
  GMAIL_CLIENT_ID: z.string().optional(),
  GMAIL_CLIENT_SECRET: z.string().optional(),
  GMAIL_REFRESH_TOKEN: z.string().optional(),
  GMAIL_SENDER: z.string().optional(),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  OPERATOR_CONTACT: required().pipe(text),
  // Empty counts as unset, like every variable (`parseConfig`).
  PRIVACY_RETENTION: z
    .string()
    // Characters as people count them: code points, not UTF-16 units (A21-P-14).
    .refine((value) => Array.from(value).length <= PRIVACY_RETENTION_MAX, {
      error: `must be at most ${String(PRIVACY_RETENTION_MAX)} characters`,
    })
    .pipe(text)
    .optional(),
  // An absolute https URL, public in the config, so no credentials, query or fragment (A31).
  SOURCE_URL: z
    .string()
    .refine(isHttpsUrl, {
      error:
        "must be an absolute https URL such as https://example.org/you/repo, with no credentials, query or fragment, at most 2048 characters",
    })
    .optional(),
  MIN_AGE: z
    .string()
    .regex(POSITIVE_INTEGER, {
      error: `must be a whole number of at least ${String(MIN_AGE_FLOOR)}`,
    })
    .optional(),
  CHILD_PROFILES: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
  // Read and checked only while CHILD_PROFILES is on (09 §1), so its rule is a cross-variable one.
  ADULT_AGE: z.string().optional(),
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET: z.string().optional(),
  ENABLED_GAMES: z.string().optional(),
  ADMIN_EMAILS: z.string().optional(),
  DICTIONARIES_ENABLED: z.string().optional(),
  DICTIONARY_UPLOADS: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
  DICTIONARIES_EXTRA: z.string().optional(),
  LOG_LEVEL: z.enum(LOG_LEVELS, { error: `must be one of ${LOG_LEVELS.join(", ")}` }).optional(),
});

type RawEnv = z.infer<typeof envSchema>;

/** Cross-variable rules, reported as `NAME: rule`. */
function crossFieldIssues(raw: RawEnv, options: ParseConfigOptions): string[] {
  const issues: string[] = [];
  const localDev = isLocalDevUrl(raw.PUBLIC_URL);

  let url: URL | null = null;
  try {
    url = new URL(raw.PUBLIC_URL);
  } catch {
    issues.push("PUBLIC_URL: must be an absolute URL such as https://play.example.org");
  }
  if (url) {
    if (url.protocol !== "https:" && !localDev) {
      issues.push(
        "PUBLIC_URL: must use https (plain http is allowed only for http://localhost, http://127.0.0.1 or http://[::1])",
      );
    }
    if (url.username !== "" || url.password !== "") {
      issues.push("PUBLIC_URL: must not contain credentials");
    }
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
      issues.push("PUBLIC_URL: must be an origin with no path, query or fragment");
    }
  }

  const secret = decodeBase64(raw.APP_SECRET);
  if (!secret || secret.length < 32) {
    issues.push("APP_SECRET: must be base64 of at least 32 random bytes");
  } else if (raw.APP_SECRET === LOCAL_DEV_APP_SECRET && !localDev) {
    issues.push("APP_SECRET: the published local-dev secret may only be used in local-dev mode");
  }

  const from = parseMailbox(raw.EMAIL_FROM);
  if (!from) {
    issues.push('EMAIL_FROM: must be an address or "Name" <address>, on one line');
  } else if (raw.EMAIL_PROVIDER !== "console" && !isSendableAddress(from.address)) {
    issues.push("EMAIL_FROM: the address must be one mail can be sent to and from (04)");
  }

  switch (raw.EMAIL_PROVIDER) {
    case "console":
      if (!localDev) {
        issues.push(
          "EMAIL_PROVIDER: console is allowed only in local-dev mode (PUBLIC_URL http://localhost)",
        );
      }
      break;
    case "smtp":
      if (options.runtime !== "node") {
        issues.push("EMAIL_PROVIDER: smtp is available only on the Node runtime");
      }
      if (raw.SMTP_URL === undefined) {
        issues.push("SMTP_URL: is required when EMAIL_PROVIDER is smtp");
      } else if (!/^smtps?:\/\/[^\s]+$/u.test(raw.SMTP_URL)) {
        issues.push("SMTP_URL: must be an smtp:// or smtps:// URL");
      }
      break;
    case "gmail":
      for (const name of [
        "GMAIL_CLIENT_ID",
        "GMAIL_CLIENT_SECRET",
        "GMAIL_REFRESH_TOKEN",
        "GMAIL_SENDER",
      ] as const) {
        if (raw[name] === undefined) {
          issues.push(`${name}: is required when EMAIL_PROVIDER is gmail`);
        }
      }
      if (raw.GMAIL_SENDER !== undefined) {
        if (!isEmailAddress(raw.GMAIL_SENDER)) {
          issues.push("GMAIL_SENDER: must be a plain email address");
        } else if (from && normaliseEmail(raw.GMAIL_SENDER) !== normaliseEmail(from.address)) {
          issues.push("GMAIL_SENDER: must equal the address in EMAIL_FROM");
        }
      }
      break;
    case "resend":
    case "postmark":
    case "ses":
      if (raw.EMAIL_API_KEY === undefined) {
        issues.push(`EMAIL_API_KEY: is required when EMAIL_PROVIDER is ${raw.EMAIL_PROVIDER}`);
      }
      break;
    case "cloudflare":
      if (options.runtime !== "cloudflare") {
        issues.push("EMAIL_PROVIDER: cloudflare is available only on the Cloudflare runtime");
      }
      break;
  }

  const vapid = [raw.VAPID_PUBLIC_KEY, raw.VAPID_PRIVATE_KEY, raw.VAPID_SUBJECT];
  if (vapid.some((value) => value !== undefined) && vapid.some((value) => value === undefined)) {
    issues.push(
      "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT: set all three to enable push, or none",
    );
  }
  if (raw.VAPID_SUBJECT !== undefined && !/^(mailto:|https:\/\/)\S+$/u.test(raw.VAPID_SUBJECT)) {
    issues.push("VAPID_SUBJECT: must be a mailto: or https:// URL");
  }
  if (
    raw.VAPID_PUBLIC_KEY !== undefined &&
    raw.VAPID_PRIVATE_KEY !== undefined &&
    !vapidKeyShapes(raw.VAPID_PUBLIC_KEY, raw.VAPID_PRIVATE_KEY)
  ) {
    issues.push(
      "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: must be an unpadded base64url P-256 key pair as " +
        "`pnpm gen:vapid` writes it (a 65-byte public point and a 32-byte private key)",
    );
  }

  if (raw.TURNSTILE_SITE_KEY !== undefined || raw.TURNSTILE_SECRET !== undefined) {
    // Until enforcement lands, keys would publish a site key and widen the CSP while nothing is
    // verified (M2b review S-3); refuse rather than give a false sense of protection.
    issues.push(
      "TURNSTILE_SITE_KEY, TURNSTILE_SECRET: Turnstile enforcement is not built yet (docs/spec/10-roadmap.md M4); unset both",
    );
  }
  if ((raw.TURNSTILE_SITE_KEY === undefined) !== (raw.TURNSTILE_SECRET === undefined)) {
    issues.push("TURNSTILE_SITE_KEY, TURNSTILE_SECRET: set both to enable Turnstile, or neither");
  }

  if (minAgeOf(raw) < MIN_AGE_FLOOR) {
    issues.push(`MIN_AGE: must be a whole number of at least ${String(MIN_AGE_FLOOR)}`);
  }
  issues.push(...adultAgeIssues(raw));

  const installed = new Set(options.installedGames.map((game) => game.type));
  for (const type of list(raw.ENABLED_GAMES) ?? []) {
    if (!isGameType(type)) {
      issues.push("ENABLED_GAMES: each entry must match ^[a-z][a-z0-9]{1,31}$");
    } else if (!installed.has(type)) {
      issues.push(`ENABLED_GAMES: "${type}" is not an installed game type`);
    }
  }

  for (const address of list(raw.ADMIN_EMAILS) ?? []) {
    if (normaliseAddress(address) === null) {
      issues.push("ADMIN_EMAILS: each entry must be an email address sign-in accepts (04)");
    }
  }

  for (const name of ["DICTIONARIES_ENABLED", "DICTIONARIES_EXTRA"] as const) {
    for (const id of list(raw[name]) ?? []) {
      if (!DICTIONARY_ID.test(id)) {
        issues.push(`${name}: each entry must match ^[a-z][a-z0-9-]{1,31}$`);
      }
    }
  }

  for (const [name, value] of Object.entries(raw)) {
    if (name.startsWith("LIMIT_")) {
      const limit = LIMIT_NAME.exec(name)?.[1];
      if (limit === undefined || !KNOWN_LIMITS.has(limit)) {
        issues.push(
          `${name}: not a known limit (the LIMIT_* names are listed in docs/spec/09-operations.md §1)`,
        );
      } else if (!POSITIVE_INTEGER.test(String(value))) {
        issues.push(`${name}: must be a positive whole number`);
      }
    }
    if (name.startsWith("GAMES_")) {
      const match = GAMES_NAME.exec(name);
      const type = match?.[1]?.toLowerCase();
      if (type === undefined || !isGameType(type)) {
        issues.push(`${name}: must be GAMES_<TYPE>_<KEY> for an installed game type`);
      } else if (!installed.has(type)) {
        issues.push(`${name}: "${type}" is not an installed game type`);
      }
    }
  }

  issues.push(...emailBudgetIssues(raw));
  return [...new Set(issues)];
}

/** `MIN_AGE` as configured, or its default. */
function minAgeOf(raw: RawEnv): number {
  return raw.MIN_AGE === undefined ? MIN_AGE_FLOOR : Number(raw.MIN_AGE);
}

/** `ADULT_AGE` as configured, or its default. */
function adultAgeOf(raw: RawEnv): number {
  return raw.ADULT_AGE === undefined ? DEFAULT_ADULT_AGE : Number(raw.ADULT_AGE);
}

/**
 * `ADULT_AGE` (09 §1): read and checked only while `CHILD_PROFILES` is on, so an instance that
 * never turns child profiles on is never refused for it. A whole number, at least
 * `ADULT_AGE_FLOOR` and at least `MIN_AGE`; the default counts too, so raising `MIN_AGE` above it
 * needs `ADULT_AGE` set.
 */
function adultAgeIssues(raw: RawEnv): string[] {
  if (raw.CHILD_PROFILES !== "true") return [];
  const rule = `ADULT_AGE: must be a whole number of at least ${String(ADULT_AGE_FLOOR)} and at least MIN_AGE`;
  if (raw.ADULT_AGE !== undefined && !POSITIVE_INTEGER.test(raw.ADULT_AGE)) return [rule];
  const adultAge = adultAgeOf(raw);
  return adultAge < ADULT_AGE_FLOOR || adultAge < minAgeOf(raw) ? [rule] : [];
}

/**
 * The outbound email budget (08 §4.2): the instance-wide email caps must not be able to send more
 * in some 24 hours than the provider's quota, when that is known.
 */
function emailBudgetIssues(raw: RawEnv): string[] {
  if (raw.EMAIL_DAILY_QUOTA !== undefined && !POSITIVE_INTEGER.test(raw.EMAIL_DAILY_QUOTA)) {
    return []; // reported by its own rule
  }
  const quota =
    raw.EMAIL_DAILY_QUOTA === undefined
      ? DEFAULT_DAILY_QUOTA[raw.EMAIL_PROVIDER]
      : Number(raw.EMAIL_DAILY_QUOTA);
  if (quota === undefined) return [];
  const limits: Record<string, number> = {};
  // The household notices' cap counts only while child profiles are offered (08 §4.2).
  const childProfiles = raw.CHILD_PROFILES === "true";
  for (const name of emailDayCaps(childProfiles)) {
    const value = raw[`LIMIT_${name}`];
    // An invalid override is reported on its own; judge the budget only on valid ones.
    if (typeof value === "string" && POSITIVE_INTEGER.test(value)) limits[name] = Number(value);
  }
  const worst = emailWorstCasePer24h({ limits }, childProfiles);
  if (worst <= quota) return [];
  const caps = emailDayCapLimits({ limits }, childProfiles);
  const values = caps.map((cap) => `LIMIT_${cap.name}=${String(cap.limit)}`).join(", ");
  const sum = caps.map((cap) => String(cap.limit)).join(" + ");
  const source = raw.EMAIL_DAILY_QUOTA === undefined ? `${raw.EMAIL_PROVIDER} default` : "set";
  return [
    `${values}: they can send W = 2 × (${sum}) = ${String(worst)} in some 24 hours, more than ` +
      `EMAIL_DAILY_QUOTA ${String(quota)} (${source}); lower them, or set EMAIL_DAILY_QUOTA to ` +
      "the provider's real limit (docs/spec/08-security.md §4.2)",
  ];
}

/** Placeholder for values the cross-variable rules have already proven present. */
function checked(value: string | undefined): string {
  return value ?? "";
}

function toConfig(raw: RawEnv, options: ParseConfigOptions): AppConfig {
  const appName = raw.APP_NAME ?? DEFAULT_APP_NAME;
  // Validated by crossFieldIssues before this runs.
  const from = parseMailbox(raw.EMAIL_FROM)?.address ?? raw.EMAIL_FROM;
  const fromHeader = raw.EMAIL_FROM.trim();
  const email = ((): EmailConfig => {
    switch (raw.EMAIL_PROVIDER) {
      case "console":
      case "cloudflare":
        return { provider: raw.EMAIL_PROVIDER, from: fromHeader };
      case "smtp":
        return { provider: "smtp", from: fromHeader, smtpUrl: checked(raw.SMTP_URL) };
      case "gmail":
        return {
          provider: "gmail",
          from: fromHeader,
          clientId: checked(raw.GMAIL_CLIENT_ID),
          clientSecret: checked(raw.GMAIL_CLIENT_SECRET),
          refreshToken: checked(raw.GMAIL_REFRESH_TOKEN),
          sender: normaliseEmail(raw.GMAIL_SENDER ?? from),
        };
      case "resend":
      case "postmark":
      case "ses":
        return {
          provider: raw.EMAIL_PROVIDER,
          from: fromHeader,
          apiKey: checked(raw.EMAIL_API_KEY),
        };
    }
  })();

  const limits: Record<string, number> = { DICT_TOTAL_BYTES: DEFAULT_LIMIT_DICT_TOTAL_BYTES };
  const gameConfig: Record<string, Record<string, string>> = {};
  for (const [name, value] of Object.entries(raw)) {
    const limit = LIMIT_NAME.exec(name);
    if (limit?.[1] !== undefined) limits[limit[1]] = Number(value);
    const game = GAMES_NAME.exec(name);
    if (game?.[1] !== undefined && game[2] !== undefined) {
      const type = game[1].toLowerCase();
      gameConfig[type] = { ...gameConfig[type], [game[2]]: String(value) };
    }
  }

  const enabledGames =
    list(raw.ENABLED_GAMES) ??
    options.installedGames.filter((game) => game.enabledByDefault).map((game) => game.type);

  return {
    appName,
    appShortName: raw.APP_SHORT_NAME ?? appName,
    publicUrl: new URL(raw.PUBLIC_URL).origin,
    appSecret: decodeBase64(raw.APP_SECRET) ?? new Uint8Array(),
    email,
    vapid:
      raw.VAPID_PUBLIC_KEY !== undefined &&
      raw.VAPID_PRIVATE_KEY !== undefined &&
      raw.VAPID_SUBJECT !== undefined
        ? {
            publicKey: raw.VAPID_PUBLIC_KEY,
            privateKey: raw.VAPID_PRIVATE_KEY,
            subject: raw.VAPID_SUBJECT,
          }
        : null,
    operatorContact: raw.OPERATOR_CONTACT,
    privacyRetention: raw.PRIVACY_RETENTION ?? null,
    sourceUrl: raw.SOURCE_URL === undefined ? null : new URL(raw.SOURCE_URL).href,
    minAge: minAgeOf(raw),
    childProfiles: raw.CHILD_PROFILES === "true" ? { adultAge: adultAgeOf(raw) } : null,
    turnstile:
      raw.TURNSTILE_SITE_KEY !== undefined && raw.TURNSTILE_SECRET !== undefined
        ? { siteKey: raw.TURNSTILE_SITE_KEY, secret: raw.TURNSTILE_SECRET }
        : null,
    limits,
    enabledGames: [...new Set(enabledGames)],
    adminEmails: [
      ...new Set(
        (list(raw.ADMIN_EMAILS) ?? [])
          .map(normaliseAddress)
          .filter((address): address is NormalisedEmail => address !== null),
      ),
    ],
    dictionariesEnabled: list(raw.DICTIONARIES_ENABLED),
    dictionaryUploads: raw.DICTIONARY_UPLOADS !== "false",
    dictionariesExtra: list(raw.DICTIONARIES_EXTRA) ?? [],
    logLevel: raw.LOG_LEVEL ?? "info",
    gameConfig,
  };
}

/** Replaces every secret value that occurs in `text` (belt and braces: no message embeds one). */
export function redactSecrets(text: string, env: Env): string {
  let result = text;
  const secrets = SECRET_VARIABLES.map((name) => env[name]).filter(
    (value): value is string => value !== undefined && value.length >= 4,
  );
  for (const secret of secrets.sort((a, b) => b.length - a.length)) {
    result = result.split(secret).join("[redacted]");
  }
  return result;
}

/**
 * The one configuration schema (09 §1): per-variable rules, then cross-variable rules (which run
 * only when every variable is individually valid), then the transformation into {@link AppConfig}.
 * Cross-variable issues carry their variable names in the message and an empty path.
 */
function configSchema(options: ParseConfigOptions) {
  return envSchema
    .superRefine((raw, ctx) => {
      for (const message of crossFieldIssues(raw, options)) {
        ctx.addIssue({ code: "custom", message, path: [] });
      }
    })
    .transform((raw) => toConfig(raw, options));
}

/**
 * Parses and validates the configuration. Empty values count as unset. Throws
 * {@link ConfigError} naming each bad variable and rule; no message ever contains a secret's
 * value.
 */
export function parseConfig(env: Env, options: ParseConfigOptions): AppConfig {
  const present = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value !== ""),
  );
  const result = configSchema(options).safeParse(present);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    const name = issue.path[0];
    const message = typeof name === "string" ? `${name}: ${issue.message}` : issue.message;
    return redactSecrets(message, env);
  });
  throw new ConfigError([...new Set(issues)]);
}
