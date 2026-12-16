/**
 * `pnpm cf:migrate` and `pnpm cf:deploy` (docs/spec/09-operations.md §3, §6): the checks and the
 * steps of one Workers deployment, in their fixed order. The order matters: every check that can
 * refuse (whose the hostname, the Worker and the database are, the orphan check of 02 §7.3) comes
 * before anything changes, and the migrations, which are additive (04
 * §Migrations), go in before the code that needs them.
 *
 * Nothing here imports game code, so it may run while a deploy token is in the environment
 * (08 §6).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findOrphans, type Installed, LIVE_GAMES_QUERY } from "@your-move/server";
import { z } from "zod";

import { describeOrphan, parseD1Output } from "../games/check-db.js";
import type { Account } from "./account.js";
import { builtDictionaries, deployableBuildId } from "./build.js";
import { DATABASE_BINDING, type DeployPaths, wranglerConfig } from "./config.js";
import type { StartLocal } from "./local.js";
import { publicSummary, redactor } from "./output.js";
import type { Secrets } from "./secrets.js";
import {
  configIssues,
  dictionaryIssues,
  type DeploySettings,
  SettingsError,
  standInSecrets,
} from "./settings.js";
import { INPUT_FILE, type Wrangler, type WranglerRun } from "./wrangler.js";

export interface DeployContext {
  readonly settings: DeploySettings;
  readonly paths: DeployPaths;
  readonly installed: Installed;
  readonly wrangler: Wrangler;
  readonly account: Account;
  /** Whether anyone may read what this prints, as they may a public project's job logs. */
  readonly publicOutput: boolean;
  readonly log: (line: string) => void;
}

export interface DeployOptions {
  readonly secrets: Secrets;
  readonly allowOrphans: boolean;
  /** Take the hostname over from whatever it belongs to now. */
  readonly takeOverHostname: boolean;
  /** Replace a Worker by this name that doesn't use this deployment's database. */
  readonly replaceWorker: boolean;
  /**
   * Rehearse without Cloudflare: the database steps run on a new local database, the built Worker
   * runs on this machine, and wrangler stops before it uploads.
   */
  readonly dryRun: boolean;
  readonly startLocal: StartLocal;
  /** Checks what an origin serves (smoke.ts). */
  readonly check: (origin: string, buildId: string) => Promise<void>;
  /** Whether a hostname has any address record. */
  readonly resolves: (hostname: string) => Promise<boolean>;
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

/** What may be shown of wrangler's output (output.ts). */
function shown({ settings, publicOutput }: DeployContext, output: string): string {
  const redacted = redactor(settings)(output).trim();
  return publicOutput ? publicSummary(redacted) : redacted;
}

/** Throws wrangler's own account of a failure, without what mustn't be shown. */
function required(context: DeployContext, what: string, run: WranglerRun): WranglerRun {
  if (run.ok) return run;
  throw new Error(`${what} failed:\n${shown(context, run.output)}`);
}

/** Where the D1 steps run: the real database, or a rehearsal's local one. */
type Where = readonly string[];
const REMOTE: Where = ["--remote"];

const TABLES_QUERY = "SELECT name FROM sqlite_master WHERE type = 'table'";
/** Tables that are there without anyone's data: SQLite's, D1's own and wrangler's list of migrations. */
const INTERNAL_TABLE = /^(?:sqlite_|_cf_|d1_migrations$)/u;
const tablesSchema = z.array(z.object({ results: z.array(z.object({ name: z.string() })) }));

function query(context: DeployContext, config: string, where: Where, sql: string): string {
  const run = context.wrangler([
    ...["d1", "execute", DATABASE_BINDING, "--config", config, ...where],
    ...["--json", "--command", sql],
  ]);
  return required(context, "reading the database", run).stdout;
}

/** Whether the database is the app's (true) or new (false); refuses one that holds other tables. */
function hasGames(context: DeployContext, config: string, where: Where): boolean {
  const tables = tablesSchema
    .parse(JSON.parse(query(context, config, where, TABLES_QUERY)))
    .flatMap(({ results }) => results.map(({ name }) => name))
    .filter((name) => !INTERNAL_TABLE.test(name));
  if (tables.length > 0 && !tables.includes("games")) {
    throw new Error(
      "D1_DATABASE_ID's database has tables but none of this app's, so it isn't this deployment's: nothing was changed",
    );
  }
  return tables.length > 0;
}

/** The id alone decides what wrangler writes to, so the name has to agree with it first. */
async function checkDatabaseName({
  account,
  settings,
  publicOutput,
}: DeployContext): Promise<void> {
  const name = await account.databaseName();
  if (name !== settings.databaseName) {
    throw new Error(
      `D1_DATABASE_ID is the id of another database than D1_DATABASE${publicOutput ? "" : ` (of ${name})`}: nothing was changed`,
    );
  }
}

function checkOrphans(
  context: DeployContext,
  config: string,
  where: Where,
  allowOrphans: boolean,
): void {
  if (!hasGames(context, config, where)) {
    context.log("games:check-db: a new database; nothing to check");
    return;
  }
  const games = parseD1Output(query(context, config, where, LIVE_GAMES_QUERY));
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
  context.log(`migrations:\n${shown(context, required(context, "the migrations", run).output)}`);
}

/** Applies the shared migrations to the deployment's database. */
export async function runMigrations(context: DeployContext): Promise<void> {
  await checkDatabaseName(context);
  await withConfig(context, (config) => {
    hasGames(context, config, REMOTE);
    migrate(context, config, REMOTE);
  });
}

/**
 * Whose the hostname and the Worker are, on every deploy: wrangler, asking nobody, replaces the DNS
 * record or the Worker that has the hostname, and whatever Worker has the name.
 */
async function checkTarget(
  { account, settings, publicOutput, log }: DeployContext,
  options: DeployOptions,
): Promise<void> {
  const holder = await account.hostnameHolder();
  if (holder !== settings.workerName && !options.takeOverHostname) {
    if (holder !== null) {
      throw new Error(
        `PUBLIC_URL's hostname belongs to another Worker${publicOutput ? "" : ` (${holder})`}, which would lose it. If that is what you want, pass --take-over-hostname`,
      );
    }
    if (await options.resolves(settings.hostname)) {
      throw new Error(
        "PUBLIC_URL's hostname isn't this Worker's and already resolves, so something else may be serving on it, and deploying would replace its DNS record. A wildcard record in the zone also makes an unused name resolve: docs/deploy.md \"Cloudflare Workers\" says how to tell. If the name is free, or to be taken over, pass --take-over-hostname",
      );
    }
  }

  const worker = await account.worker();
  if (worker === null) log("the Worker doesn't exist yet: this is its first deploy");
  else if (worker.databaseId !== settings.databaseId && !options.replaceWorker) {
    throw new Error(
      "a Worker named WORKER_NAME exists and doesn't use this deployment's database, so it may be something else's. If it is to be replaced, pass --replace-worker",
    );
  }
  const missing = settings.requiredSecrets.filter(
    (name) => options.secrets[name] === undefined && !worker?.secrets.includes(name),
  );
  if (missing.length > 0) {
    throw new Error(
      `the Worker doesn't have every secret these settings need; give them with --secrets-dir: ${missing.join(", ")} (docs/deploy.md "Cloudflare Workers")`,
    );
  }
}

/** How much of a failed rehearsal's log is shown; each round of checks repeats the same lines. */
const LOCAL_LINES = 40;

/** Runs the built Worker on this machine with these settings, and checks what it serves. */
async function tryLocally(
  context: DeployContext,
  options: DeployOptions,
  config: string,
  persistTo: string,
  buildId: string,
): Promise<void> {
  const secrets = standInSecrets(context.settings);
  const local = await options.startLocal({ config, persistTo, secrets });
  try {
    await options.check(local.origin, buildId);
  } catch (error) {
    throw new Error(
      `the Worker doesn't work with these settings (run on this machine): ${(error as Error).message}\n${shown(context, local.output()).split("\n").slice(-LOCAL_LINES).join("\n")}`,
      { cause: error },
    );
  } finally {
    await local.stop();
  }
}

/** The whole deployment, with the check of what it serves. */
export async function runDeploy(context: DeployContext, options: DeployOptions): Promise<void> {
  const { settings, paths, wrangler, log } = context;
  const buildId = deployableBuildId(paths);
  const issues = [
    ...configIssues(settings, options.secrets, context.installed),
    ...dictionaryIssues(settings, builtDictionaries(paths)),
  ];
  if (issues.length > 0) throw new SettingsError(issues);

  if (!options.dryRun) {
    await checkTarget(context, options);
    await checkDatabaseName(context);
  }
  await withConfig(context, async (config, directory) => {
    const where: Where = options.dryRun ? ["--local", "--persist-to", directory] : REMOTE;
    checkOrphans(context, config, where, options.allowOrphans);
    migrate(context, config, where);
    if (options.dryRun) await tryLocally(context, options, config, directory, buildId);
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
    log(`deploy:\n${shown(context, required(context, "wrangler deploy", run).output)}`);
  });
  if (!options.dryRun) await options.check(`https://${settings.hostname}`, buildId);
}
