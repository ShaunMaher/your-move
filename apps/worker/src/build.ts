/**
 * Builds the Worker's app and sweeps from its vars, secrets and bindings (docs/spec/09-operations.md
 * §3). It runs at global scope (index.ts), where workerd refuses I/O, timers and random values and
 * the clock reads 1970, so it uses none of them: it's synchronous, the dictionaries' index is in the
 * bundle, and what it logs is held until a request (held-logger.ts). Nothing request-scoped is
 * captured: background work goes through each request's own `ctx` (`waitUntil`), which index.ts
 * hands to the app.
 */
import {
  coreEmailSender,
  corePushSender,
  createJsonLogger,
  type InstalledGame,
  installedSchema,
  type OpenApiDocument,
  parseConfig,
  parseIndex,
  registryMismatches,
  resolveClientIp,
} from "@your-move/server";

import { d1Repositories } from "./d1.js";
import { assetDictionaries } from "./dictionaries.js";
import { type HeldLogger, heldLogger } from "./held-logger.js";
import { type Built, workerRuntime } from "./runtime.js";

/** The Worker's vars, secrets and bindings. */
export type Env = Readonly<Record<string, unknown>>;

/** A startup problem whose message carries no configuration value (safe to log in full). */
export class StartupError extends Error {
  override readonly name = "StartupError";
}

/** What the build generated, bundled with the Worker. */
export interface Bundled {
  /** The generated registry of installed games (02 §7.3). */
  readonly games: readonly InstalledGame[];
  /** `generated/installed.json`, unparsed. */
  readonly installed: unknown;
  /** The built-in dictionaries' index (03 §10), unparsed. */
  readonly dictionaryIndex: unknown;
  /** The committed OpenAPI document (05 §Versioning). */
  readonly openApiDocument: OpenApiDocument;
}

/** The app and sweeps, and the logger they were built with. */
export interface WorkerBuild extends Built {
  readonly log: HeldLogger;
}

/** Throws for a configuration it can't run with. `sink` writes one log line. */
export function buildWorker(env: Env, bundled: Bundled, sink: (line: string) => void): WorkerBuild {
  const db = env["DB"];
  if (db === undefined || db === null || typeof db !== "object") {
    throw new StartupError("The D1 binding DB is missing (09 §3).");
  }
  const assets = env["ASSETS"];
  if (assets === undefined || assets === null || typeof assets !== "object") {
    throw new StartupError("The static assets binding ASSETS is missing (09 §3).");
  }
  const strings = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  const installed = installedSchema.parse(bundled.installed);
  const mismatches = registryMismatches(bundled.games, installed);
  if (mismatches.length > 0) {
    throw new StartupError(
      `The game registry does not match installed.json: ${mismatches.join("; ")}`,
    );
  }
  const config = parseConfig(strings, {
    runtime: "cloudflare",
    installedGames: Object.entries(installed).map(([type, entry]) => ({
      type,
      enabledByDefault: entry.enabledByDefault,
    })),
  });
  const now = (): Date => new Date();
  const log = heldLogger(createJsonLogger({ level: config.logLevel, now, sink }));
  const platform = {
    repos: d1Repositories(db as D1Database),
    dictionaries: assetDictionaries(assets as Fetcher, parseIndex(bundled.dictionaryIndex)),
    config,
    log,
    now,
    email: coreEmailSender(config, log, now),
    push: corePushSender(config, log, now),
    // Workers always sit behind Cloudflare, which sets CF-Connecting-IP (08 §4.1).
    clientIp: (request: Request) =>
      resolveClientIp(request.headers, {
        mode: "cloudflare",
        socketAddress: null,
        hops: 1,
        trustedPeers: [],
      }),
  };
  return { ...workerRuntime(platform, bundled.games, bundled.openApiDocument), log };
}
