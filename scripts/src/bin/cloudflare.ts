/**
 * The Workers deployment commands (docs/spec/09-operations.md §3, §6; docs/deploy.md "Cloudflare
 * Workers"). `pnpm cf:bundle` also builds this file into the self-contained bundle the CI deploy
 * jobs run, so it must never import a game package (08 §6).
 *
 *   pnpm cf:deploy   [--settings <file>] [--secrets-dir <dir>] [--allow-orphans]
 *                    [--take-over-hostname] [--replace-worker] [--dry-run]
 *   pnpm cf:migrate  [--settings <file>]
 *   pnpm cf:smoke    [--settings <file>]
 *   pnpm cf:config   [--settings <file>] --out <file>
 *
 * The settings come from the file (`NAME=value` lines, 09 §1), or without one from the environment.
 * Wrangler signs in with `CLOUDFLARE_API_TOKEN`, or the operator's own `wrangler login`.
 */
import { lookup } from "node:dns/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, parseEnv } from "node:util";

import { installedSchema } from "@your-move/server";

import { cloudflareAccount } from "../cloudflare/account.js";
import { deployableBuildId } from "../cloudflare/build.js";
import { deployPaths, wranglerConfig } from "../cloudflare/config.js";
import { type DeployContext, runDeploy, runMigrations } from "../cloudflare/deploy.js";
import { localWorker } from "../cloudflare/local.js";
import { readSecrets } from "../cloudflare/secrets.js";
import { readSettings } from "../cloudflare/settings.js";
import { smoke } from "../cloudflare/smoke.js";
import { wranglerProcess } from "../cloudflare/wrangler.js";
import { checkOutFile } from "../secrets/out-file.js";
import { fail, ROOT_DIR, run } from "./cli.js";

const log = (line: string): void => {
  console.log(line);
};

/** Whether a hostname has an address; anything but a clear "no" is an error. */
async function resolves(hostname: string): Promise<boolean> {
  try {
    await lookup(hostname);
    return true;
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === "ENOTFOUND" || code === "ENODATA") return false;
    throw new Error(`looking up PUBLIC_URL's hostname failed (${code ?? "unknown"})`, {
      cause: error,
    });
  }
}

const [command = "", ...args] = process.argv.slice(2);

run(`cf:${command}`, async () => {
  const { values } = parseArgs({
    args,
    options: {
      settings: { type: "string" },
      "secrets-dir": { type: "string" },
      "allow-orphans": { type: "boolean", default: false },
      "take-over-hostname": { type: "boolean", default: false },
      "replace-worker": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const paths = deployPaths(ROOT_DIR);
  const installed = installedSchema.parse(JSON.parse(readFileSync(paths.installed, "utf8")));
  const dryRun = values["dry-run"];
  // A rehearsal reaches nothing of Cloudflare's, so its output holds only the settings, redacted.
  const inCi = Boolean(process.env["CI"]) && !dryRun;
  const settings = readSettings(
    values.settings === undefined ? process.env : parseEnv(readFileSync(values.settings, "utf8")),
    {
      installed,
      exact: values.settings !== undefined,
      // Never a setting, so it is looked for in the environment even when those are in a file.
      tokenMissing:
        inCi &&
        (command === "deploy" || command === "migrate") &&
        !process.env["CLOUDFLARE_API_TOKEN"],
    },
  );
  const wrangler = wranglerProcess(ROOT_DIR, process.env);
  const context: DeployContext = {
    settings,
    paths,
    installed,
    wrangler,
    account: cloudflareAccount(settings, wrangler, process.env),
    publicOutput: inCi,
    log,
  };
  // On this machine there is nothing to wait for but the Worker starting.
  const timing = dryRun ? { rounds: 1, delayMs: 1_000, limitMs: 30_000 } : {};
  const check = (origin: string, buildId: string) =>
    smoke({ origin, buildId, fetch, sleep, log, ...timing });

  switch (command) {
    case "deploy": {
      const directory = values["secrets-dir"];
      const { secrets, ignored } =
        directory === undefined ? { secrets: {}, ignored: [] } : readSecrets(directory);
      if (ignored.length > 0) log(`--secrets-dir: not the app's, ignored: ${ignored.join(", ")}`);
      await runDeploy(context, {
        secrets,
        allowOrphans: values["allow-orphans"],
        takeOverHostname: values["take-over-hostname"],
        replaceWorker: values["replace-worker"],
        dryRun,
        resolves,
        startLocal: localWorker(ROOT_DIR, process.env),
        check,
      });
      return;
    }
    case "migrate":
      return runMigrations(context);
    case "smoke":
      return check(`https://${settings.hostname}`, deployableBuildId(paths));
    case "config": {
      if (values.out === undefined) fail("cf:config", ["pass --out <file>"]);
      const file = checkOutFile(values.out, ROOT_DIR);
      const config = wranglerConfig(readFileSync(paths.example, "utf8"), settings, paths);
      writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
      log(`cf:config: wrote ${file}`);
      return;
    }
    default:
      fail("cloudflare", ["the command is one of deploy, migrate, smoke and config"]);
  }
});
