/**
 * The session gate of every authenticated route (06 §4, 05 §Conventions): a valid, unexpired
 * session cookie of a user who isn't suspended. Bearer tokens arrive in M3; until then a request
 * with an `Authorization` header is refused.
 *
 * A child profile's session (06 §9) counts as no session while `CHILD_PROFILES` is off (§9.1), is
 * suspended with its managing adult (§9.11), and reaches only the routes of the route table's
 * Child column (05 §Token scopes, §9.5): this is the one place that column is enforced.
 */
import type { MiddlewareHandler } from "hono";

import { suspended } from "../accounts/children.js";
import { isLocalDev } from "../config/local-dev.js";
import { background } from "../http/background.js";
import { errorBody } from "../http/error-log.js";
import type { AppEnv, Platform } from "../platform.js";
import { childMayCall } from "./child-routes.js";
import { clearedSessionCookie, loadSession, readSessionCookie } from "./session.js";

const MESSAGES = {
  BAD_REQUEST: "The request was rejected.",
  UNAUTHENTICATED: "Please sign in.",
  SUSPENDED: "This account is suspended.",
  CHILD_NOT_ALLOWED: "That isn't available on this profile.",
} as const;

export function requireSession(platform: Platform): MiddlewareHandler<AppEnv> {
  const localDev = isLocalDev(platform.config);
  return async (c, next) => {
    const fail = (status: 400 | 401 | 403, code: keyof typeof MESSAGES) =>
      c.json(errorBody(c, code, MESSAGES[code]), status);
    const token = readSessionCookie(c.req.header("Cookie"), localDev);
    if (c.req.header("Authorization") !== undefined) {
      // A cookie and a bearer token together are refused (05 §Conventions); tokens alone can't
      // authenticate until M3.
      return token === null ? fail(401, "UNAUTHENTICATED") : fail(400, "BAD_REQUEST");
    }
    if (token === null) return fail(401, "UNAUTHENTICATED");
    const loaded = await loadSession(platform.repos, token, platform.now().getTime());
    if (loaded === null) {
      c.header("Set-Cookie", clearedSessionCookie(localDev), { append: true });
      return fail(401, "UNAUTHENTICATED");
    }
    const { active, touch } = loaded;
    const child = active.user.kind === "child";
    // Kept, not cleared: the profile and its devices stay while the setting is off, and the
    // managing adult can still sign this device out (06 §9.1).
    if (child && (platform.config.childProfiles === null || active.manager === null)) {
      return fail(401, "UNAUTHENTICATED");
    }
    if (suspended(active.user, active.manager)) return fail(403, "SUSPENDED");
    if (child && !childMayCall(c)) return fail(403, "CHILD_NOT_ALLOWED");
    // Only now: a refused request doesn't keep a session alive (06 §9.1).
    if (touch !== null) background(c, platform, touch);
    c.set("session", active);
    await next();
    return undefined;
  };
}
