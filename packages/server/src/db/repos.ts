/**
 * The repository implementations, written once over the shared query code and run by either
 * adapter's {@link Database} (docs/spec/03-architecture.md §4). Multi-statement writes go through
 * one atomic batch; nothing here opens an interactive transaction.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import {
  apiTokenRepo,
  authEventRepo,
  otpRepo,
  rateLimitRepo,
  sessionRepo,
  userRepo,
} from "./auth-repos.js";
import { type Database, runBatch, type Statement } from "./database.js";
import { feedbackRepo } from "./feedback-repos.js";
import { householdRepo } from "./household-repos.js";
import { inviteRepo } from "./invite-repos.js";
import { joinLinkRepo } from "./join-link-repos.js";
import { emailSuppressionRepo, nudgeRepo } from "./nudge-repos.js";
import { pushSubscriptionRepo } from "./push-repos.js";
import { heldSeat } from "./queries/departures.js";
import { guardedInsert, transitionStatements } from "./queries/transition.js";
import type {
  GameRepo,
  GameWriteSet,
  NewGame,
  NewGameExtras,
  NewGamePlayer,
  PublicActionRecord,
  Repositories,
} from "./repositories.js";
import { UNPLAYED } from "./repositories.js";
import {
  gameActions,
  gamePlayers,
  gameResources,
  games,
  invites,
  joinLinks,
  users,
} from "./schema.js";

/** The `game_actions` columns history may show: never `action` or `rng` (04 invariant 4). */
const PUBLIC_ACTION_COLUMNS = {
  gameId: gameActions.gameId,
  seq: gameActions.seq,
  seat: gameActions.seat,
  kind: gameActions.kind,
  record: gameActions.record,
  describe: gameActions.describe,
  via: gameActions.via,
  createdAt: gameActions.createdAt,
};

/** A `game_players` row that makes its user a member (04 §Membership). */
const IS_MEMBER = or(
  inArray(gamePlayers.state, ["joined", "playing", "out"]),
  and(eq(gamePlayers.state, "invited"), inArray(gamePlayers.delivery, ["normal", "hidden"])),
);

const LIVE = inArray(games.status, ["lobby", "active"]);

/** The game a finished game's rematch link names, aliased so it can be read in the same query. */
const unplayed = alias(games, "unplayed");

/**
 * Players by seat, then in the order their rows were added: the creator, then the invitees as
 * typed, so a lobby lists them stably. SQLite's `rowid` is that order on both drivers.
 */
const PLAYER_ORDER = [asc(gamePlayers.seat), sql`${gamePlayers}.rowid`] as const;

function gameRepo(db: Database): GameRepo {
  return {
    async create(game: NewGame, players: readonly NewGamePlayer[], extras: NewGameExtras = {}) {
      const statements: Statement[] = [
        db.insert(games).values(game),
        ...players.map((player) => db.insert(gamePlayers).values({ ...player, gameId: game.id })),
        ...(extras.resources ?? []).map((resource) =>
          db.insert(gameResources).values({ ...resource, gameId: game.id }),
        ),
        ...(extras.invites ?? []).map((invite) =>
          db.insert(invites).values({ ...invite, gameId: game.id }),
        ),
        ...(extras.joinLink === undefined
          ? []
          : [db.insert(joinLinks).values({ ...extras.joinLink, gameId: game.id })]),
      ];
      await runBatch(db, statements);
    },
    async createRematch(finishedId, game, players, extras = {}) {
      // Every insert, and the link written last, holds only while the finished game has no
      // rematch or one that ended unplayed: a batch that loses the race inserts nothing and links
      // nothing. The linked game's ending is terminal, so it can't change under the batch.
      const replaceable = or(
        isNull(games.rematchGameId),
        inArray(
          games.rematchGameId,
          db
            .select({ id: unplayed.id })
            .from(unplayed)
            .where(
              or(
                eq(unplayed.status, UNPLAYED.always),
                and(
                  inArray(unplayed.status, [...UNPLAYED.ifNoAction]),
                  eq(unplayed.actionCount, 0),
                  or(isNull(unplayed.endReason), ne(unplayed.endReason, UNPLAYED.operatorCancel)),
                ),
              ),
            ),
        ),
      );
      const open = sql`EXISTS (SELECT 1 FROM ${games} WHERE ${games.id} = ${finishedId} AND ${games.status} = 'finished' AND ${replaceable})`;
      const statements: Statement[] = [
        guardedInsert(db, games, game, open),
        ...players.map((row) => guardedInsert(db, gamePlayers, { ...row, gameId: game.id }, open)),
        ...(extras.resources ?? []).map((resource) =>
          guardedInsert(db, gameResources, { ...resource, gameId: game.id }, open),
        ),
        ...(extras.invites ?? []).map((invite) =>
          guardedInsert(db, invites, { ...invite, gameId: game.id }, open),
        ),
        db
          .update(games)
          .set({ rematchGameId: game.id })
          .where(and(eq(games.id, finishedId), eq(games.status, "finished"), replaceable))
          .returning({ id: games.id }),
      ];
      const results = await runBatch(db, statements);
      const linked = results.at(-1);
      return Array.isArray(linked) && linked.length === 1;
    },
    async get(id) {
      return (await db.select().from(games).where(eq(games.id, id)).get()) ?? null;
    },
    async rematchRead(gameId, userId) {
      const row = await db
        .select({
          id: games.id,
          status: games.status,
          createdAt: games.createdAt,
          actionCount: games.actionCount,
          endReason: games.endReason,
          viewerState: gamePlayers.state,
          viewerDelivery: gamePlayers.delivery,
        })
        .from(games)
        .leftJoin(
          gamePlayers,
          and(eq(gamePlayers.gameId, games.id), eq(gamePlayers.userId, userId)),
        )
        .where(eq(games.id, gameId))
        .get();
      if (row === undefined) return null;
      const { viewerState, viewerDelivery, ...game } = row;
      return { game, viewerState, viewerDelivery };
    },
    async load(id) {
      const [gameRows, playerRows, linkRows] = await db.batch([
        db.select().from(games).where(eq(games.id, id)),
        db
          .select()
          .from(gamePlayers)
          .where(eq(gamePlayers.gameId, id))
          .orderBy(...PLAYER_ORDER),
        // The link's times only: its token hash never leaves the join-link repository.
        db
          .select({ createdAt: joinLinks.createdAt, expiresAt: joinLinks.expiresAt })
          .from(joinLinks)
          .where(eq(joinLinks.gameId, id)),
      ]);
      const game = gameRows[0];
      return game === undefined
        ? null
        : { game, players: playerRows, joinLink: linkRows[0] ?? null };
    },
    async players(gameId) {
      return db
        .select()
        .from(gamePlayers)
        .where(eq(gamePlayers.gameId, gameId))
        .orderBy(...PLAYER_ORDER);
    },
    async playersOf(gameIds) {
      if (gameIds.length === 0) return [];
      return db
        .select()
        .from(gamePlayers)
        .where(inArray(gamePlayers.gameId, [...gameIds]))
        .orderBy(asc(gamePlayers.gameId), ...PLAYER_ORDER);
    },
    async resources(gameId) {
      return db
        .select({
          kind: gameResources.kind,
          resourceId: gameResources.resourceId,
          version: gameResources.version,
        })
        .from(gameResources)
        .where(eq(gameResources.gameId, gameId))
        .orderBy(asc(gameResources.kind), asc(gameResources.resourceId));
    },
    async actions(gameId) {
      return db
        .select()
        .from(gameActions)
        .where(eq(gameActions.gameId, gameId))
        .orderBy(asc(gameActions.seq));
    },
    async history(gameId, afterSeq, limit) {
      return db
        .select(PUBLIC_ACTION_COLUMNS)
        .from(gameActions)
        .where(and(eq(gameActions.gameId, gameId), sql`${gameActions.seq} > ${afterSeq}`))
        .orderBy(asc(gameActions.seq))
        .limit(limit);
    },
    async lastActions(gameIds) {
      if (gameIds.length === 0) return [];
      const rows: PublicActionRecord[] = await db
        .select(PUBLIC_ACTION_COLUMNS)
        .from(gameActions)
        .innerJoin(
          games,
          and(eq(games.id, gameActions.gameId), eq(games.actionCount, gameActions.seq)),
        )
        .where(inArray(gameActions.gameId, [...gameIds]));
      return rows;
    },
    async listForUser(query) {
      const ended = sql`coalesce(${games.endedAt}, ${games.updatedAt})`;
      const invitation =
        query.invitations === undefined
          ? // Hidden invitations only in their own list (06 §6.7).
            or(ne(gamePlayers.state, "invited"), ne(gamePlayers.delivery, "hidden"))
          : // Open invitations only: an ended lobby's can't be accepted (A2 review P-1).
            and(
              eq(gamePlayers.state, "invited"),
              eq(gamePlayers.delivery, query.invitations),
              eq(games.status, "lobby"),
            );
      const rows = await db
        .select({
          game: {
            id: games.id,
            gameType: games.gameType,
            gameVersion: games.gameVersion,
            status: games.status,
            endReason: games.endReason,
            aiAssistance: games.aiAssistance,
            seats: games.seats,
            turnTimeoutDays: games.turnTimeoutDays,
            startedAt: games.startedAt,
            lastActionAt: games.lastActionAt,
            createdAt: games.createdAt,
            version: games.version,
            state: sql<string | null>`CASE WHEN ${games.status} = 'active' THEN ${games.state} END`,
            finalSummary:
              query.publicSummary === true
                ? sql<string | null>`json_extract(${games.finalViews}, '$.public.summary')`
                : sql<
                    string | null
                  >`CASE WHEN ${gamePlayers.seat} IS NOT NULL THEN json_extract(${games.finalViews}, '$.seats[' || ${gamePlayers.seat} || '].summary') END`,
          },
          member: gamePlayers,
        })
        .from(gamePlayers)
        .innerJoin(games, eq(games.id, gamePlayers.gameId))
        .where(
          and(
            eq(gamePlayers.userId, query.userId),
            IS_MEMBER,
            invitation,
            or(
              LIVE,
              and(eq(games.status, "finished"), gte(ended, query.finishedSince)),
              and(
                inArray(games.status, ["declined", "cancelled", "expired"]),
                gte(ended, query.endedSince),
              ),
            ),
            query.status === undefined ? undefined : eq(games.status, query.status),
            query.gameType === undefined ? undefined : eq(games.gameType, query.gameType),
            query.after === undefined
              ? undefined
              : or(
                  lt(games.lastActionAt, query.after.lastActionAt),
                  and(
                    eq(games.lastActionAt, query.after.lastActionAt),
                    lt(games.id, query.after.id),
                  ),
                ),
          ),
        )
        .orderBy(desc(games.lastActionAt), desc(games.id))
        .limit(query.limit);
      return rows;
    },
    async markSeen(gameId, userId, version) {
      await db
        .update(gamePlayers)
        .set({
          lastSeenVersion: sql`max(${gamePlayers.lastSeenVersion}, min(${version}, (SELECT ${games.version} FROM ${games} WHERE ${games.id} = ${gameId})))`,
        })
        .where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.userId, userId)));
    },
    async overdueLobbies(userId, createdBefore, limit) {
      const rows = await db
        .select({ id: games.id })
        .from(gamePlayers)
        .innerJoin(games, eq(games.id, gamePlayers.gameId))
        .where(
          and(
            eq(gamePlayers.userId, userId),
            IS_MEMBER,
            eq(games.status, "lobby"),
            lte(games.createdAt, createdBefore),
          ),
        )
        .orderBy(asc(games.createdAt), asc(games.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async householdLobbies(blockerId, blockedId, { createdAfter, installed, limit }) {
      if (installed.length === 0) return [];
      // An `invited` or `joined` row in the game of `id` or one of their children; with
      // `childOnly`, of a child profile only. Over-including a lobby only costs a look at it.
      const holds = (id: string, childOnly: boolean) =>
        sql`EXISTS (SELECT 1 FROM ${gamePlayers} JOIN ${users} ON ${users.id} = ${gamePlayers.userId} WHERE ${gamePlayers.gameId} = ${games.id} AND ${gamePlayers.state} IN ('invited', 'joined') AND (${users.id} = ${id} OR (${users.kind} = 'child' AND ${users.ownerUserId} = ${id})) AND (${childOnly ? 1 : 0} = 0 OR ${users.kind} = 'child'))`;
      const rows = await db
        .select({ id: games.id })
        .from(games)
        .where(
          and(
            eq(games.status, "lobby"),
            gt(games.createdAt, createdAfter),
            or(
              ...installed.map((pair) =>
                and(eq(games.gameType, pair.gameType), eq(games.gameVersion, pair.gameVersion)),
              ),
            ),
            holds(blockerId, false),
            holds(blockedId, false),
            or(holds(blockerId, true), holds(blockedId, true)),
          ),
        )
        .orderBy(asc(games.createdAt), asc(games.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async blockableLobbies(viewerId, otherId, { createdAfter, installed, limit }) {
      if (installed.length === 0) return [];
      const mine = alias(gamePlayers, "mine");
      const theirs = alias(gamePlayers, "theirs");
      const rows = await db
        .select({ id: games.id })
        .from(games)
        .innerJoin(mine, and(eq(mine.gameId, games.id), eq(mine.userId, viewerId)))
        .innerJoin(theirs, and(eq(theirs.gameId, games.id), eq(theirs.userId, otherId)))
        .where(
          and(
            eq(games.status, "lobby"),
            gt(games.createdAt, createdAfter),
            // An orphaned game takes no transition (02 §7.3): it never uses up the call's lobbies.
            or(
              ...installed.map((pair) =>
                and(eq(games.gameType, pair.gameType), eq(games.gameVersion, pair.gameVersion)),
              ),
            ),
            // The viewer is a member (04 §Membership): never through an `inert` row, which they
            // can't see.
            or(
              eq(mine.state, "joined"),
              and(eq(mine.state, "invited"), inArray(mine.delivery, ["normal", "hidden"])),
            ),
            // A row the viewer can already tell is theirs (06 §6.10): joined, or the creator's own
            // pick (an open typed invitation keeps its `invite_email`, A12-S-3).
            or(
              eq(theirs.state, "joined"),
              and(
                eq(mine.joinedVia, "creator"),
                eq(theirs.state, "invited"),
                isNull(theirs.inviteEmail),
              ),
            ),
          ),
        )
        .orderBy(asc(games.createdAt), asc(games.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async departures(userId, installed, limit) {
      if (installed.length === 0) return [];
      const rows = await db
        .select({ id: games.id })
        .from(gamePlayers)
        .innerJoin(games, eq(games.id, gamePlayers.gameId))
        .where(heldSeat(userId, installed))
        .orderBy(asc(games.createdAt), asc(games.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },
    async countLiveCreated(userId) {
      const row = await db
        .select({ n: count() })
        .from(games)
        .where(and(eq(games.createdBy, userId), LIVE))
        .get();
      return row?.n ?? 0;
    },
    async countLiveCreatedWithInvite(userId, emailHash) {
      const row = await db
        .select({ n: count(sql`DISTINCT ${games.id}`) })
        .from(invites)
        .innerJoin(games, eq(games.id, invites.gameId))
        .where(
          and(
            eq(invites.inviterId, userId),
            eq(invites.emailHash, emailHash),
            eq(games.createdBy, userId),
            LIVE,
          ),
        )
        .get();
      return row?.n ?? 0;
    },
    async countLiveCreatedWithUser(userId, otherId) {
      const row = await db
        .select({ n: count(sql`DISTINCT ${games.id}`) })
        .from(gamePlayers)
        .innerJoin(games, eq(games.id, gamePlayers.gameId))
        .where(
          and(
            eq(gamePlayers.userId, otherId),
            // Rows that have joined, and invitations picked by id (`invited` without a typed
            // address: an open typed invitation keeps its `invite_email`, the invariant pinned
            // as A12-S-3). Not "every row without `invite_email`" (A12-S2-1): a typed row also
            // loses its address while the game is still live, when a start drops it or it is
            // declined in a lobby that stays open, and keeps its `user_id`, so counting it would
            // tie a typed address to an account (Q3). Accepted undercount: a picked invitation
            // declined in a lobby that stays open stops counting; the daily pair limit still
            // bounds it. An explicit pick marker (M4) would allow counting every picked row.
            or(
              isNotNull(gamePlayers.joinedAt),
              and(eq(gamePlayers.state, "invited"), isNull(gamePlayers.inviteEmail)),
            ),
            eq(games.createdBy, userId),
            LIVE,
          ),
        )
        .get();
      return row?.n ?? 0;
    },
    async applyTransition(gameId: string, expectedVersion: number, writes: GameWriteSet) {
      // A fresh random token per attempt (03 §5.2): a loser's token is never stored, so none of
      // its guarded writes can match.
      const token = crypto.randomUUID();
      const [won] = await runBatch(
        db,
        transitionStatements(db, gameId, expectedVersion, token, writes),
      );
      return Array.isArray(won) && won.length === 1 ? "ok" : "stale";
    },
    async liveGames() {
      return db
        .select({ id: games.id, gameType: games.gameType, gameVersion: games.gameVersion })
        .from(games)
        .where(LIVE);
    },
    async allOverdueLobbies(createdBefore, limit) {
      const rows = await db
        .select({ id: games.id })
        .from(games)
        .where(and(eq(games.status, "lobby"), lte(games.createdAt, createdBefore)))
        .orderBy(asc(games.createdAt), asc(games.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },
  };
}

/** The repositories over one adapter's database. */
export function createRepositories(db: Database): Repositories {
  return {
    users: userRepo(db),
    games: gameRepo(db),
    nudges: nudgeRepo(db),
    emailSuppressions: emailSuppressionRepo(db),
    invites: inviteRepo(db),
    joinLinks: joinLinkRepo(db),
    pushSubscriptions: pushSubscriptionRepo(db),
    otp: otpRepo(db),
    sessions: sessionRepo(db),
    rateLimits: rateLimitRepo(db),
    authEvents: authEventRepo(db),
    apiTokens: apiTokenRepo(db),
    feedback: feedbackRepo(db),
    household: householdRepo(db),
  };
}
