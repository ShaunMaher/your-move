/**
 * When the Worker's app is built (docs/spec/09-operations.md §3): once at global scope, so isolate
 * startup pays for it and not a request, and again only for a request whose configuration isn't the
 * one it was built with. Cloudflare may keep an isolate when only a variable, a secret or a binding
 * changes, and then hands the new values to each request while global scope keeps the old.
 */
import { ConfigError, GameConfigError, ResourceConfigError } from "@your-move/server";

import { type Env, StartupError, type WorkerBuild } from "./build.js";

/** Why the app couldn't be built, with no configuration value in it. */
export interface StartupFailure {
  readonly message: string;
  readonly errorClass: string;
}

interface Attempt {
  /** A copy of what it was built from. */
  readonly env: Env;
  readonly outcome: { readonly built: WorkerBuild } | { readonly failure: StartupFailure };
}

/** The same names and values: text by value, bindings by identity. A few microseconds. */
function sameEnv(a: Env, b: Env): boolean {
  const names = Object.keys(b);
  return names.length === Object.keys(a).length && names.every((name) => a[name] === b[name]);
}

/**
 * What may be logged of a failed build. ConfigError and the game and resource configuration errors
 * name variables, never values, and StartupError messages carry no values; anything else is
 * described by class only, since its message might quote configuration.
 */
function describeFailure(error: unknown): StartupFailure {
  const safe =
    error instanceof ConfigError ||
    error instanceof StartupError ||
    error instanceof GameConfigError ||
    error instanceof ResourceConfigError;
  return {
    message: safe ? error.message : "startup failed",
    errorClass: error instanceof Error ? error.name : typeof error,
  };
}

/**
 * Builds with `env` now, never throwing, and returns what each request and scheduled run calls
 * with its own `env` for the app: null if it can't be built, which is reported each time (Workers
 * can't refuse to start). A failed build is kept too: it does no I/O, so only another configuration
 * would end differently.
 */
export function startWorker(
  build: (env: Env) => WorkerBuild,
  env: Env,
  report: (failure: StartupFailure) => void,
): (env: Env) => WorkerBuild | null {
  const attempt = (from: Env): Attempt => {
    const copy = { ...from };
    try {
      return { env: copy, outcome: { built: build(copy) } };
    } catch (error) {
      return { env: copy, outcome: { failure: describeFailure(error) } };
    }
  };
  let current = attempt(env);
  return (given) => {
    const changed = !sameEnv(current.env, given);
    if (changed) current = attempt(given);
    const { outcome } = current;
    if ("failure" in outcome) {
      report(outcome.failure);
      return null;
    }
    outcome.built.log.release();
    if (changed) outcome.built.log.info("the app was rebuilt: its configuration changed");
    return outcome.built;
  };
}
