/**
 * The `CHILD_PROFILES` guard (docs/spec/06-auth.md §9.1): with the setting off, a household route
 * answers the `404` of an unregistered path, signed in or not, except the reading and restricting
 * routes kept for a session of an adult who manages child profiles, which go on to the session
 * gate and answer as with the setting on. Registered ahead of the session middleware.
 */
import type { Context, MiddlewareHandler } from "hono";

import { loadSession, readSessionCookie } from "../auth/session.js";
import { isLocalDev } from "../config/local-dev.js";
import { errorBody } from "../http/error-log.js";
import type { AppEnv, Platform } from "../platform.js";

/** The `404` of an unregistered path. */
export const unregistered = (c: Context<AppEnv>) =>
  c.json(errorBody(c, "NOT_FOUND", "Not found."), 404);

/**
 * The guard. `kept` says which requests to these paths stay for a managing adult with the
 * setting off; every other one is the unregistered `404`.
 */
export function childProfilesGuard(
  platform: Platform,
  kept: (c: Context<AppEnv>) => boolean,
): MiddlewareHandler<AppEnv> {
  const { config, repos } = platform;
  const localDev = isLocalDev(config);
  return async (c, next) => {
    if (config.childProfiles !== null) return next();
    if (!kept(c) || c.req.header("Authorization") !== undefined) return unregistered(c);
    const token = readSessionCookie(c.req.header("Cookie"), localDev);
    // Not refreshed here: requireSession does that once the request passes (an expired session
    // is deleted, as anywhere a session is read).
    const loaded =
      token === null ? null : await loadSession(repos, token, platform.now().getTime());
    const active = loaded?.active ?? null;
    if (active?.user.kind !== "human") return unregistered(c);
    if (!(await repos.users.managesChildren(active.user.id))) return unregistered(c);
    return next();
  };
}
