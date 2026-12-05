/**
 * A child's games as its managing adult sees them, and who a viewer may pick in a game with a
 * child (docs/spec/06-auth.md §9.6, §9.9; 05 §Households and child profiles; alpha A36):
 *
 * - `GET /api/v1/household/children/:id/games`: the child's games as the game list selects them
 *   for the child, with the players exactly as the child's envelope shows them and only the
 *   **public** summary, never the child's view, seat summary or `final_views` entry (04
 *   invariant 4). Nothing new is recorded to build it (06 §9.9).
 * - `POST …/children/:id/games/:gameId/leave`: Take <child> out of this game, the child's own
 *   Decline, Leave, Resign or Cancel, whichever applies.
 * - `GET /api/v1/players/household`: the household's pickable people.
 *
 * The two children's routes are kept for a managing adult with `CHILD_PROFILES` off (06 §9.1); the
 * players route is the unregistered `404` then. Ownership first: another household's child or a
 * game the child holds no row in is `404` before anything else (06 §9.2).
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { householdPlayersRoute, leaveChildGameRoute, listChildGamesRoute } from "@your-move/shared";
import type { Context } from "hono";

import { accountNeedsOnboarding } from "../accounts/children.js";
import { checkLimits } from "../auth/limits.js";
import { requireSession } from "../auth/require-session.js";
import { liveSessionCutoffs } from "../auth/session.js";
import type { UserRecord } from "../db/repositories.js";
import { depart } from "../games/departure.js";
import { expireOverdueLobbies } from "../games/expiry.js";
import { plainText, shownUserIds, summaryOf, visiblePlayers } from "../games/present.js";
import type { RandomFactory } from "../games/random.js";
import type { GameRegistry } from "../games/registry.js";
import { ApiError } from "../http/api-error.js";
import { background } from "../http/background.js";
import { honoPath } from "../http/hono-path.js";
import type { AppEnv, Platform } from "../platform.js";
import { adultOf, pairAllowed } from "./allowed.js";
import { canBePicked } from "./picks.js";
import { readHousehold } from "./read.js";
import { childProfilesGuard, unregistered } from "./setting-guard.js";

export interface ChildGameRouteOptions {
  readonly platform: Platform;
  readonly registry: GameRegistry;
  readonly random: RandomFactory;
}

const DAY = 86_400_000;
const LIST_PAGE = 50;
/** As `GET /api/v1/games` (05): finished games 90 days, other endings 7 days. */
const FINISHED_LISTED_MS = 90 * DAY;
const ENDED_LISTED_MS = 7 * DAY;
const LIST_CURSOR = /^([0-9]{1,16}):([0-9a-f-]{36})$/u;

function parseCursor(cursor: string | undefined) {
  if (cursor === undefined) return undefined;
  const match = LIST_CURSOR.exec(cursor);
  if (match === null) throw ApiError.of("BAD_REQUEST");
  return { lastActionAt: Number(match[1]), id: match[2] ?? "" };
}

export function registerChildGameRoutes(
  app: OpenAPIHono<AppEnv>,
  options: ChildGameRouteOptions,
): void {
  const { platform, registry } = options;
  const { repos, config } = platform;
  const now = (): number => platform.now().getTime();

  const session = requireSession(platform);
  // Both children's routes are reading or restricting: kept with the setting off (06 §9.1).
  const keptOff = childProfilesGuard(platform, () => true);
  for (const path of [honoPath(listChildGamesRoute.path), honoPath(leaveChildGameRoute.path)]) {
    app.use(path, keptOff);
    app.use(path, session);
  }
  app.on("GET", householdPlayersRoute.path, async (c, next) =>
    config.childProfiles === null ? unregistered(c) : next(),
  );
  app.on("GET", householdPlayersRoute.path, session);

  /** One of the viewer's own child profiles, or the `404` (06 §9.2: ownership first). */
  const ownChild = async (adultId: string, childId: string): Promise<void> => {
    const child = await repos.household.child(adultId, childId, liveSessionCutoffs(now()));
    if (child === null) throw ApiError.of("NOT_FOUND");
  };

  app.openapi(listChildGamesRoute, async (c) => {
    const { user } = c.get("session");
    const { id } = c.req.valid("param");
    const after = parseCursor(c.req.valid("query").cursor);
    await ownChild(user.id, id);
    const at = now();
    // As the child's own list would: no overdue lobby is listed as open (lazy expiry).
    await expireOverdueLobbies(repos, id, at);
    const rows = await repos.games.listForUser({
      userId: id,
      finishedSince: at - FINISHED_LISTED_MS,
      endedSince: at - ENDED_LISTED_MS,
      ...(after === undefined ? {} : { after }),
      limit: LIST_PAGE + 1,
      publicSummary: true,
    });
    const page = rows.slice(0, LIST_PAGE);
    const players = await repos.games.playersOf(page.map((row) => row.game.id));
    const lobbies = new Set(
      page.filter((row) => row.game.status === "lobby").map((row) => row.game.id),
    );
    const users = new Map(
      (await repos.users.findByIds(shownUserIds(players, (gameId) => lobbies.has(gameId)))).map(
        (found) => [found.id, found],
      ),
    );
    const games = page.map(({ game, member }) => {
      const rowsOf = players.filter((row) => row.gameId === game.id);
      const summary = summaryOf({
        game,
        players: rowsOf,
        viewer: member,
        type: registry.get(game.gameType),
        public: true,
      });
      return {
        id: game.id,
        gameType: game.gameType,
        status: game.status,
        endReason: game.endReason,
        // Exactly as the child's envelope shows them, judged for the child (05 §Common types).
        players: visiblePlayers({ game, players: rowsOf, users, viewer: member }).map((player) => ({
          ...(player.userId === null ? {} : { userId: player.userId }),
          displayName: player.displayName,
          seat: player.seat,
          state: player.state,
        })),
        summary: { headline: plainText(summary.headline) },
        createdAt: game.createdAt,
        lastActionAt: game.lastActionAt,
      };
    });
    const last = page.at(-1);
    const nextCursor =
      rows.length > LIST_PAGE && last !== undefined
        ? `${String(last.game.lastActionAt)}:${last.game.id}`
        : null;
    return c.json({ games, nextCursor }, 200);
  });

  app.openapi(leaveChildGameRoute, async (c) => {
    const { user } = c.get("session");
    const { id, gameId } = c.req.valid("param");
    const [limit] = await checkLimits(repos, config, now(), [
      { name: "WRITES_USER_MINUTE", key: user.id, amount: 1 },
    ]);
    if (limit?.exceeded === true) throw ApiError.of("RATE_LIMITED");
    await ownChild(user.id, id);
    // Restricting is never gated (06 §9.2): the child's own transition, recorded as made in the
    // app (a person asked for it), with its pushes as the child's (03 §7).
    const outcome = await depart(
      {
        platform,
        registry,
        random: options.random,
        defer: (task) => {
          background(c, platform, task);
        },
      },
      gameId,
      id,
      "app",
    );
    if (outcome === "missing") throw ApiError.of("NOT_FOUND");
    if (outcome === "nothing") throw ApiError.of("WRONG_STATUS");
    if (outcome === "stale") throw ApiError.of("STALE_GAME");
    return c.body(null, 204);
  });

  app.openapi(householdPlayersRoute, async (c: Context<AppEnv>) => {
    const account = c.get("session");
    const { user } = account;
    if (accountNeedsOnboarding(account, config)) throw ApiError.of("ONBOARDING_REQUIRED");
    // The household's adult: the viewer, or a child's managing adult.
    const adultId = user.kind === "child" ? adultOf(user) : user.id;
    if (adultId === null || user.kind === "agent") return c.json({ players: [] }, 200);
    const children = await repos.household.children(adultId, liveSessionCutoffs(now()));
    const household = await readHousehold(repos, [
      user.id,
      adultId,
      ...children.map((child) => child.id),
    ]);
    const adult = household.users.get(adultId);
    const candidates: UserRecord[] = [
      ...(user.kind === "child" && adult !== undefined ? [adult] : []),
      ...children.flatMap((child) => household.users.get(child.id) ?? []),
    ];
    const players = candidates
      .filter(
        (candidate) =>
          candidate.id !== user.id &&
          canBePicked(household, candidate, config) &&
          pairAllowed(household, user.id, candidate.id),
      )
      .map((candidate) => ({
        userId: candidate.id,
        displayName: candidate.displayName ?? "",
        ...(candidate.kind === "child" ? { adultName: adult?.displayName ?? "" } : {}),
      }));
    return c.json({ players }, 200);
  });
}
