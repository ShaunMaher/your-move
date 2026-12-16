/**
 * `pnpm cf:bundle`: what the Workers deploy jobs run, since they install nothing
 * (docs/spec/11-engineering.md §9). Into scripts/dist/deploy go `cloudflare.mjs`, the deployment
 * commands with the `games:check-db` logic in one file, and `wrangler/`, wrangler from the
 * lockfile, installed without running any package's scripts. Nothing here runs game code, so the CI
 * job that makes them can install without scripts too (08 §6). The depth matters: `ROOT_DIR` (cli.ts)
 * is three directories up, as it is from scripts/src/bin.
 */
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { build } from "esbuild";

import { loadInstanceConfig } from "../games/load.js";
import { ROOT_DIR, run } from "./cli.js";

run("cf:bundle", async () => {
  const directory = join(ROOT_DIR, "scripts/dist/deploy");
  rmSync(directory, { recursive: true, force: true });
  const { metafile } = await build({
    absWorkingDir: ROOT_DIR,
    entryPoints: [join(ROOT_DIR, "scripts/src/bin/cloudflare.ts")],
    outfile: join(directory, "cloudflare.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node26",
    metafile: true,
    logLevel: "warning",
  });
  // 08 §6: no game code where the deploy token is. The packages' names come from the instance's
  // configuration, which is data: this runs no game code either.
  const instance = await loadInstanceConfig(ROOT_DIR);
  const packages = instance.games.map((game) => `node_modules/${game.package}/`);
  const games = Object.keys(metafile.inputs).filter(
    (input) =>
      /^(?:games|generated)\//u.test(input) || packages.some((name) => input.includes(name)),
  );
  if (games.length > 0) throw new Error(`the bundle holds game code: ${games.join(", ")}`);
  execFileSync(
    "pnpm",
    [
      ...["--filter", "@your-move/cloudflare-deployer", "--config.node-linker=hoisted"],
      ...["deploy", "--dev", "--ignore-scripts", join(directory, "wrangler")],
    ],
    { cwd: ROOT_DIR, stdio: "inherit" },
  );
});
