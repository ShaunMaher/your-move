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

const isBinding = (value: unknown): boolean => typeof value === "object" && value !== null;

/**
 * How two configurations differ: in their names or text (`settings`), only in which objects their
 * bindings are (`bindings`), or not at all. A few microseconds.
 */
function difference(a: Env, b: Env): "settings" | "bindings" | null {
  const names = Object.keys(b);
  if (names.length !== Object.keys(a).length) return "settings";
  const changed = names.filter((name) => a[name] !== b[name]);
  if (changed.length === 0) return null;
  return changed.every((name) => isBinding(a[name]) && isBinding(b[name]))
    ? "bindings"
    : "settings";
}

/**
 * What may be logged of a failed build (09 §1). ConfigError and the game and resource configuration
 * errors name variables and never quote a secret, and StartupError messages carry no values;
 * anything else is described by class only, since its message might quote one.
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
 * can't refuse to start). A failed build is kept too, whatever the error: it does no I/O, so only
 * another configuration would end differently.
 *
 * A changed binding is known by its object, and that a binding stays one object from request to
 * request is proven only in local workerd. Two requests in a row that differ in nothing else mean
 * it doesn't here: from then on only names and text are compared, rather than rebuild every time.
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
  let bindingsKeepIdentity = true;
  let rebuiltForBindings = false;
  return (given) => {
    let changed = difference(current.env, given);
    if (changed === "bindings" && rebuiltForBindings) bindingsKeepIdentity = false;
    if (changed === "bindings" && !bindingsKeepIdentity) changed = null;
    rebuiltForBindings = changed === "bindings";
    if (changed !== null) current = attempt(given);
    const { outcome } = current;
    if ("failure" in outcome) {
      report(outcome.failure);
      return null;
    }
    outcome.built.log.release();
    if (changed !== null) {
      outcome.built.log.info("the app was rebuilt: its configuration changed", { changed });
    }
    return outcome.built;
  };
}
