/**
 * The wrangler configuration of one Workers deployment (docs/spec/09-operations.md §3), made from
 * `apps/worker/wrangler.example.toml`: whatever this doesn't set (the Cron Triggers, the assets'
 * routing, the compatibility date, placement, logging) is the example's, so the two can't drift.
 * It names the prebuilt Worker and assets by absolute path, so the file can live anywhere.
 */
import { join } from "node:path";

import { parse } from "smol-toml";

import type { DeploySettings } from "./settings.js";

type Table = Readonly<Record<string, unknown>>;

/** The database binding the Worker reads (apps/worker/src/index.ts). */
export const DATABASE_BINDING = "DB";

/** Where the build's output and the migrations are, under the repository root. */
export function deployPaths(root: string) {
  const worker = join(root, "apps/worker");
  return {
    example: join(worker, "wrangler.example.toml"),
    main: join(worker, "dist/worker/index.js"),
    assets: join(worker, "dist/assets"),
    migrations: join(root, "packages/server/migrations"),
    installed: join(root, "generated/installed.json"),
  };
}

export type DeployPaths = ReturnType<typeof deployPaths>;

/** The configuration as an object for a `wrangler.json`. */
export function wranglerConfig(
  example: string,
  settings: DeploySettings,
  paths: DeployPaths,
): Record<string, unknown> {
  const base = parse(example);
  const databases = base["d1_databases"] as readonly Table[];
  if (databases.length !== 1 || databases[0]?.["binding"] !== DATABASE_BINDING) {
    throw new Error(`wrangler.example.toml must bind exactly one D1 database, ${DATABASE_BINDING}`);
  }
  return {
    ...base,
    name: settings.workerName,
    account_id: settings.accountId,
    main: paths.main,
    routes: [{ pattern: settings.hostname, custom_domain: true }],
    assets: { ...(base["assets"] as Table), directory: paths.assets },
    d1_databases: [
      {
        ...databases[0],
        database_name: settings.databaseName,
        database_id: settings.databaseId,
        migrations_dir: paths.migrations,
      },
    ],
    vars: settings.vars,
    // Wrangler then refuses a deploy that would leave the Worker without one of these.
    secrets: { required: settings.requiredSecrets },
  };
}
