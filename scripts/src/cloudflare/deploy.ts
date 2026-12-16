/**
 * `pnpm cf:migrate` and `pnpm cf:deploy` (docs/spec/09-operations.md §3, §6): the checks and the
 * steps of one Workers deployment, in their fixed order. The order matters: the orphan check
 * refuses before anything changes (02 §7.3), and the migrations, which are additive (04
 * §Migrations), go in before the code that needs them.
 *
 * Nothing here imports game code, so it may run while a deploy token is in the environment
 * (08 §6).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  findOrphans,
  type Installed,
  LIVE_GAMES_QUERY,
  renderHeadersFile,
  type SecurityHeaderOptions,
} from "@your-move/server";

import { describeOrphan, isMissingGamesTable, parseD1Output } from "../games/check-db.js";
import { DATABASE_BINDING, type DeployPaths, wranglerConfig } from "./config.js";
import type { Secrets } from "./secrets.js";
import { configIssues, type DeploySettings, SettingsError } from "./settings.js";
import { INPUT_FILE, redactor, type Wrangler, type WranglerRun } from "./wrangler.js";

/**
 * What the static headers of any Workers deployment are built with: `PUBLIC_URL` is always https
 * there, and Turnstile isn't built yet (09 §1). So one build serves every environment.
 */
export const STATIC_HEADERS: SecurityHeaderOptions = { hsts: true, turnstile: false };

export interface DeployContext {
  readonly settings: DeploySettings;
  readonly paths: DeployPaths;
  readonly installed: Installed;
  readonly wrangler: Wrangler;
  readonly log: (line: string) => void;
}

export interface DeployOptions {
  readonly secrets: Secrets;
  readonly allowOrphans: boolean;
  /** Let a first deploy take over a hostname that already resolves. */
  readonly takeOverHostname: boolean;
  /**
   * Rehearse without Cloudflare: the database steps run on a new local database and wrangler
   * stops before it uploads.
   */
  readonly dryRun: boolean;
  /** Whether a hostname has any address record. */
  readonly resolves: (hostname: string) => Promise<boolean>;
}

/** Refuses a build whose static headers weren't made for a deployment. */
export function checkStaticHeaders(paths: DeployPaths): void {
  for (const file of [paths.main, paths.assets, paths.installed]) {
    if (!existsSync(file)) throw new Error(`${file} is missing: run pnpm build first`);
  }
  if (readFileSync(join(paths.assets, "_headers"), "utf8") !== renderHeadersFile(STATIC_HEADERS)) {
    throw new Error(
      "the build's static headers aren't a deployment's (was it made by pnpm dev:worker, or with an http PUBLIC_URL?): run pnpm build again with PUBLIC_URL and TURNSTILE_ENABLED unset",
    );
  }
}

/** Runs `body` with the configuration in a directory of its own, removed afterwards. */
async function withConfig<T>(
  { settings, paths }: DeployContext,
  body: (config: string, directory: string) => T | Promise<T>,
): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "workers-deploy-"));
  try {
    const config = join(directory, "wrangler.json");
    const example = readFileSync(paths.example, "utf8");
    writeFileSync(config, JSON.stringify(wranglerConfig(example, settings, paths)), {
      mode: 0o600,
    });
    return await body(config, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Throws wrangler's own account of a failure, without the deployment's identifiers. */
function required(context: DeployContext, what: string, run: WranglerRun): WranglerRun {
  if (run.ok) return run;
  throw new Error(`${what} failed:\n${redactor(context.settings)(run.output).trim()}`);
}

/** Where the D1 steps run: the real database, or a rehearsal's local one. */
type Where = readonly string[];
const REMOTE: Where = ["--remote"];

function checkOrphans(
  context: DeployContext,
  config: string,
  where: Where,
  allowOrphans: boolean,
): void {
  const run = context.wrangler([
    ...["d1", "execute", DATABASE_BINDING, "--config", config, ...where],
    ...["--json", "--command", LIVE_GAMES_QUERY],
  ]);
  if (!run.ok && isMissingGamesTable(run.output)) {
    context.log("games:check-db: no games table yet; nothing to check");
    return;
  }
  const games = parseD1Output(required(context, "games:check-db", run).stdout);
  const orphans = findOrphans(games, context.installed);
  if (orphans.length > 0 && !allowOrphans) {
    throw new Error(
      `games:check-db: this build would orphan live games (02 §7.3):\n${orphans.map((orphan) => `  - ${describeOrphan(orphan)}`).join("\n")}`,
    );
  }
  context.log(
    `games:check-db: ${String(games.length)} live game(s), ${String(orphans.length)} orphaned${orphans.length > 0 ? " (allowed: the sweep will cancel them)" : ""}`,
  );
}

function migrate(context: DeployContext, config: string, where: Where): void {
  const run = context.wrangler([
    ...["d1", "migrations", "apply", DATABASE_BINDING, "--config", config, ...where],
  ]);
  context.log(redactor(context.settings)(required(context, "the migrations", run).output).trim());
}

/** Applies the shared migrations to the deployment's database. */
export function runMigrations(context: DeployContext): Promise<void> {
  return withConfig(context, (config) => {
    migrate(context, config, REMOTE);
  });
}

/**
 * What only a first deploy has to settle. Its secrets must come with it, since they can't be set
 * on a Worker that doesn't exist. And wrangler, not asking anyone, silently replaces whatever DNS
 * record or Worker the hostname has, so a hostname in use needs the operator's word.
 */
async function checkFirstDeploy(
  context: DeployContext,
  config: string,
  options: DeployOptions,
): Promise<void> {
  const run = context.wrangler(["deployments", "list", "--config", config, "--json"]);
  if (run.ok) return;
  // Cloudflare's codes for "no such Worker".
  if (!/\[code: (?:10007|10090)\]/u.test(run.output)) {
    required(context, "looking for the Worker", run);
  }
  context.log("the Worker doesn't exist yet: this is its first deploy");
  const missing = context.settings.requiredSecrets.filter(
    (name) => options.secrets[name] === undefined,
  );
  if (missing.length > 0) {
    throw new Error(
      `a first deploy must bring the Worker's secrets with --secrets-dir; missing: ${missing.join(", ")} (docs/deploy.md "Cloudflare Workers")`,
    );
  }
  if (!options.takeOverHostname && (await options.resolves(context.settings.hostname))) {
    throw new Error(
      "PUBLIC_URL's hostname already resolves, so something may be serving on it, and deploying would replace its DNS record. If that is what you want, pass --take-over-hostname",
    );
  }
}

/** The whole deployment, up to the smoke check. */
export async function runDeploy(context: DeployContext, options: DeployOptions): Promise<void> {
  const { settings, wrangler, log } = context;
  checkStaticHeaders(context.paths);
  const issues = configIssues(settings, options.secrets, context.installed);
  if (issues.length > 0) throw new SettingsError(issues);

  await withConfig(context, async (config, directory) => {
    const where: Where = options.dryRun ? ["--local", "--persist-to", directory] : REMOTE;
    if (!options.dryRun) await checkFirstDeploy(context, config, options);
    checkOrphans(context, config, where, options.allowOrphans);
    migrate(context, config, where);
    const given = Object.keys(options.secrets);
    if (given.length > 0) log(`secrets sent with this deploy: ${given.sort().join(", ")}`);
    const run = wrangler(
      [
        ...["deploy", "--no-bundle", "--config", config],
        ...(options.dryRun ? ["--dry-run"] : []),
        ...(given.length > 0 ? ["--secrets-file", INPUT_FILE] : []),
      ],
      given.length > 0 ? JSON.stringify(options.secrets) : undefined,
    );
    log(redactor(settings)(required(context, "wrangler deploy", run).output).trim());
  });
}
