/**
 * The route table's **Child** column (docs/spec/05-api.md §Token scopes, 06 §9.5, 08 T35): the
 * routes a child profile's session may call. Deny by default: every other route answers a child
 * `403 CHILD_NOT_ALLOWED`, so a route added later refuses children until it is listed here. The
 * session gate checks it for every authenticated route (`requireSession`); what a listed route
 * lets a child send (`PATCH /api/v1/me`'s `settings.theme`, a push subscription only while its
 * `notifications` setting is on) its handler checks.
 */
import {
  acceptInvitationRoute,
  cancelGameRoute,
  catalogRoute,
  createBlockRoute,
  createGameRoute,
  declineGameRoute,
  getGameRoute,
  getMeRoute,
  historyRoute,
  householdPlayersRoute,
  listBlocksRoute,
  listGamesRoute,
  logoutRoute,
  markSeenRoute,
  patchMeRoute,
  previewRoute,
  recentPlayersRoute,
  rematchRoute,
  removeSeatRoute,
  resignGameRoute,
  startGameRoute,
  submitActionRoute,
  subscribePushRoute,
  unsubscribePushRoute,
} from "@your-move/shared";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

import { honoPath } from "../http/hono-path.js";

/** The WebSocket joins this list when it exists. */
const CHILD_ROUTES: ReadonlySet<string> = new Set(
  [
    // Its own account, the catalog and its games.
    getMeRoute,
    catalogRoute,
    listGamesRoute,
    getGameRoute,
    historyRoute,
    previewRoute,
    // Acting in its games.
    submitActionRoute,
    resignGameRoute,
    markSeenRoute,
    declineGameRoute,
    acceptInvitationRoute,
    // Games and rematches with the people 06 §9.6 allows (alpha A36), the lobbies it created,
    // and who it may pick.
    createGameRoute,
    rematchRoute,
    startGameRoute,
    cancelGameRoute,
    removeSeatRoute,
    recentPlayersRoute,
    householdPlayersRoute,
    // Its theme, blocking, push and signing out.
    patchMeRoute,
    listBlocksRoute,
    createBlockRoute,
    subscribePushRoute,
    unsubscribePushRoute,
    logoutRoute,
  ].map((route) => `${route.method.toUpperCase()} ${honoPath(route.path)}`),
);

/**
 * Whether a child profile's session may call the route this request matched: the first match
 * registered for the request's exact method. Middleware registered for every method (`ALL`) is
 * passed over; the games routes register their session middleware per method on exactly their
 * own paths, so that entry has the API route's key either way. A per-method middleware on a wider
 * pattern would change the key and refuse the child (deny by default), and the route walk in
 * tests/contract would show it. A runtime's own routes come after the core's. Anything else is
 * refused: an unknown method on a known path, and `HEAD` (Hono answers it as `GET`, but the
 * method stays `HEAD`).
 */
export function childMayCall(c: Context): boolean {
  const route = matchedRoutes(c).find((candidate) => candidate.method === c.req.method);
  return route !== undefined && CHILD_ROUTES.has(`${route.method} ${route.path}`);
}
