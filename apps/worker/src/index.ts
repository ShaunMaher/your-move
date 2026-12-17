/**
 * The Cloudflare Worker entry (docs/spec/03-architecture.md §9, 09 §3). Workers Static Assets
 * serve the SPA with the generated `_headers`; this Worker runs first only for the server paths
 * (`run_worker_first` in wrangler.example.toml), which the core app serves, and last for paths that
 * match no asset (shell.ts). Its Cron Triggers run the core's sweep (03 §8).
 *
 * The app is built here at global scope, before any request (startup.ts).
 */

import openApiDocument from "@your-move/api-client/openapi.json" with { type: "json" };
import dictionaryIndex from "@your-move/dictionary/served-index.json" with { type: "json" };
import { isServerPath, type OpenApiDocument } from "@your-move/server";
import { env as startupEnv } from "cloudflare:workers";

import installed from "../../../generated/installed.json" with { type: "json" };
import { installedGames as games } from "../../../generated/server-registry.js";
import { buildWorker, type Bundled, type Env } from "./build.js";
import { runScheduled } from "./scheduled.js";
import { serveUnmatched } from "./shell.js";
import { startWorker } from "./startup.js";

const bundled: Bundled = {
  games,
  installed,
  dictionaryIndex,
  // Declared `unknown` (bundled.d.ts); build.test.ts compares it with what the routes generate.
  openApiDocument: openApiDocument as OpenApiDocument,
};

/** The app for a request's configuration; null (logged) if it can't be built. */
const workerFor = startWorker(
  (env) =>
    buildWorker(env, bundled, (line) => {
      console.log(line);
    }),
  startupEnv as Env,
  ({ message, errorClass }) => {
    console.error(message, { errorClass });
  },
);

export default {
  async fetch(request, env, ctx) {
    if (!isServerPath(new URL(request.url).pathname)) {
      return serveUnmatched(request, env["ASSETS"] as Fetcher, String(env["PUBLIC_URL"]));
    }
    const worker = workerFor(env);
    if (worker === null) {
      // Startup failed before the app existed: deliberately outside the request log and the
      // per-request error contract (05 §Errors), which only the app's handlers uphold. The
      // failure was logged by `workerFor`.
      return Response.json(
        { error: { code: "INTERNAL", message: "Something went wrong." } },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }
    return worker.app.fetch(request, env, ctx);
  },
  // The Cron Triggers (wrangler.example.toml): a sweep run every 15 minutes, and the deletion
  // step's own run between them (03 §8, 09 §3).
  async scheduled(controller, env) {
    await runScheduled(controller, workerFor(env));
  },
} satisfies ExportedHandler<Record<string, unknown>>;
