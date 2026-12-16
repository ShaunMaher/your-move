/**
 * The last step of the Worker's build (apps/worker's `build` script): writes the build's id among
 * its static files, for `pnpm cf:deploy` and the check of what a hostname serves (09 §6).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { BUILD_ID_PATH, computeBuildId } from "../cloudflare/build.js";
import { deployPaths } from "../cloudflare/config.js";
import { ROOT_DIR, run } from "./cli.js";

run("cf-build-id", () => {
  const paths = deployPaths(ROOT_DIR);
  const id = computeBuildId(paths);
  writeFileSync(join(paths.assets, BUILD_ID_PATH), `${id}\n`);
  console.log(`cf-build-id: ${id}`);
  return Promise.resolve();
});
