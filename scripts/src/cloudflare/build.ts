/**
 * The build a deployment uploads (docs/spec/09-operations.md §3, §6). Its id is a hash of the Worker
 * and of every static file, written among the static files as {@link BUILD_ID_PATH}: Cloudflare
 * serves both from one version, so the id a hostname answers says which build it runs. It tells
 * nothing else: it is a hash of what the hostname serves and of the Worker's public source.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseIndex, renderHeadersFile, type SecurityHeaderOptions } from "@your-move/server";

export const BUILD_ID_PATH = "/build-id.txt";

/**
 * What the static headers of any Workers deployment are built with: `PUBLIC_URL` is always https
 * there, and Turnstile isn't built yet (09 §1). So one build serves every environment.
 */
export const STATIC_HEADERS: SecurityHeaderOptions = { hsts: true, turnstile: false };

interface Build {
  /** The bundled Worker. */
  readonly main: string;
  /** The static files' directory. */
  readonly assets: string;
}

const sha256 = (data: Uint8Array | string): string =>
  createHash("sha256").update(data).digest("hex");

/** The id of the build in these places, from its content. */
export function computeBuildId({ main, assets }: Build): string {
  const files = readdirSync(assets, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(assets.length))
    .map((path) => path.replace(/^\/*/u, "/"))
    .filter((path) => path !== BUILD_ID_PATH)
    .sort();
  const lines = files.map((path) => `${sha256(readFileSync(join(assets, path)))} ${path}`);
  return sha256([`${sha256(readFileSync(main))} worker`, ...lines].join("\n"));
}

/**
 * The id of a build fit to deploy. Refuses one that is missing, whose static headers weren't made
 * for a deployment, or whose files aren't all of one build.
 */
export function deployableBuildId(build: Build): string {
  const idFile = join(build.assets, BUILD_ID_PATH);
  for (const file of [build.main, build.assets]) {
    if (!existsSync(file)) throw new Error(`${file} is missing: run pnpm build first`);
  }
  const headers = readFileSync(join(build.assets, "_headers"), "utf8");
  if (headers !== renderHeadersFile(STATIC_HEADERS)) {
    throw new Error(
      "the build's static headers aren't a deployment's (was it made by pnpm dev:worker, or with an http PUBLIC_URL?): run pnpm build again with PUBLIC_URL and TURNSTILE_ENABLED unset",
    );
  }
  const id = computeBuildId(build);
  if (!existsSync(idFile) || readFileSync(idFile, "utf8").trim() !== id) {
    throw new Error("the build's files aren't all of one build: run pnpm build again");
  }
  return id;
}

/** The ids of the dictionaries in the build. */
export function builtDictionaries({ assets }: Build): string[] {
  const index = readFileSync(join(assets, "dictionaries/index.json"), "utf8");
  return parseIndex(JSON.parse(index)).dictionaries.map((dictionary) => dictionary.id);
}
