/**
 * The statements of one game transition (docs/spec/03-architecture.md §5.2). Statement 1 bumps the
 * version and stores a fresh write token only if the game is still at the expected version; every
 * dependent write is guarded by that token, so only the winner's writes can take effect:
 *
 *   UPDATE games SET ..., version = version + 1, write_token = :token
 *     WHERE id = :id AND version = :expected RETURNING id
 *   INSERT INTO game_actions (...) SELECT ... WHERE (SELECT write_token FROM games WHERE id = :id) = :token
 *   UPDATE game_players SET ... WHERE id = ? AND game_id = :id
 *     AND (SELECT write_token FROM games WHERE id = :id) = :token
 *
 * A guard on the version would be wrong both ways: `version = expected` skips the winner's own
 * dependent writes, `version = expected + 1` lets the loser's through.
 */
import { and, eq, getTableColumns, inArray, is, SQL, sql } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";

import type { Database, Statement } from "../database.js";
import type { BlockPair, GameWriteSet } from "../repositories.js";
import {
  blocks,
  gameActions,
  gamePlayers,
  games,
  joinLinks,
  pastOpponents,
  users,
} from "../schema.js";

/** True only while `token` is the game's stored write token: this transition won. */
export function tokenGuard(gameId: string, token: string): SQL {
  return sql`(SELECT ${games.writeToken} FROM ${games} WHERE ${games.id} = ${gameId}) = ${token}`;
}

/**
 * `INSERT INTO <table> (<every column>) SELECT <values> WHERE <guard>`: inserts `row` only while
 * the guard holds. Drizzle lists every column of the table for an insert-select, so a column left
 * out of `row` gets its schema default (or NULL); values go through each column's driver mapping,
 * exactly as a plain insert would. A value may be SQL (a scalar subquery), used as written.
 */
export function guardedInsert<T extends SQLiteTable>(
  db: Database,
  table: T,
  row: { [K in keyof T["$inferInsert"]]: T["$inferInsert"][K] | SQL },
  guard: SQL,
) {
  const given = row as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!(key in getTableColumns(table))) throw new Error(`unknown column "${key}"`);
  }
  const values = Object.entries(getTableColumns(table)).map(([key, column]) => {
    const value: unknown =
      given[key] !== undefined
        ? given[key]
        : column.hasDefault
          ? (column.default as unknown)
          : null;
    return is(value, SQL) ? value : sql.param(value, column);
  });
  return db.insert(table).select(sql`SELECT ${sql.join(values, sql`, `)} WHERE ${guard}`);
}

/** No block in either direction between the two users (04 invariant 6). */
export function unblocked(a: string, b: string): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${blocks} WHERE (${blocks.blockerId} = ${a} AND ${blocks.blockedId} = ${b}) OR (${blocks.blockerId} = ${b} AND ${blocks.blockedId} = ${a}))`;
}

/** No block in either direction between `userId` and any other `joined` member of the game. */
function unblockedWithJoined(gameId: string, userId: string): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${gamePlayers} JOIN ${blocks} ON (${blocks.blockerId} = ${userId} AND ${blocks.blockedId} = ${gamePlayers.userId}) OR (${blocks.blockerId} = ${gamePlayers.userId} AND ${blocks.blockedId} = ${userId}) WHERE ${gamePlayers.gameId} = ${gameId} AND ${gamePlayers.state} = 'joined' AND ${gamePlayers.userId} <> ${userId})`;
}

/**
 * None of these directed blocks exists (03 §5.2's household guard): one statement with one bound
 * parameter however many pairs, so D1's limit on bound parameters is never reached.
 */
function noneOfBlocks(pairs: readonly BlockPair[]): SQL {
  const json = JSON.stringify(pairs.map((pair) => [pair.blockerId, pair.blockedId]));
  return sql`NOT EXISTS (SELECT 1 FROM ${blocks} JOIN json_each(${json}) AS wanted ON ${blocks.blockerId} = json_extract(wanted.value, '$[0]') AND ${blocks.blockedId} = json_extract(wanted.value, '$[1]'))`;
}

/** Both users are people with accounts of their own: never a child profile or an AI account. */
function bothHuman(a: string, b: string): SQL {
  return sql`(SELECT COUNT(*) FROM ${users} WHERE ${users.id} IN (${a}, ${b}) AND ${users.kind} = 'human') = 2`;
}

/** The statements of one transition, statement 1 first. */
export function transitionStatements(
  db: Database,
  gameId: string,
  expectedVersion: number,
  token: string,
  writes: GameWriteSet,
): [Statement, ...Statement[]] {
  const guard = tokenGuard(gameId, token);
  const link = writes.requireJoinLink;
  const actor = writes.requireUnblocked;
  const first = db
    .update(games)
    .set({ ...writes.game, version: sql`${games.version} + 1`, writeToken: token })
    .where(
      and(
        eq(games.id, gameId),
        eq(games.version, expectedVersion),
        link === undefined
          ? undefined
          : sql`EXISTS (SELECT 1 FROM ${joinLinks} WHERE ${joinLinks.gameId} = ${gameId} AND ${joinLinks.tokenHash} = ${link.tokenHash} AND ${joinLinks.expiresAt} > ${link.now})`,
        actor === undefined ? undefined : unblockedWithJoined(gameId, actor.userId),
        writes.requireNoBlocks === undefined || writes.requireNoBlocks.length === 0
          ? undefined
          : noneOfBlocks(writes.requireNoBlocks),
      ),
    )
    .returning({ id: games.id });
  const dependent: Statement[] = [
    ...(writes.insertPlayers ?? []).map((player) =>
      guardedInsert(db, gamePlayers, { ...player, gameId }, guard),
    ),
    ...(writes.updatePlayers ?? []).map(({ id, set }) =>
      db
        .update(gamePlayers)
        .set(set)
        .where(and(eq(gamePlayers.id, id), eq(gamePlayers.gameId, gameId), guard)),
    ),
    ...(writes.insertActions ?? []).map((action) =>
      guardedInsert(db, gameActions, { ...action, gameId }, guard),
    ),
    ...(writes.pastOpponents ?? []).map((pair) =>
      guardedInsert(
        db,
        pastOpponents,
        pair,
        // No past opponents with a child (06 §9.7 rule 6), whatever CHILD_PROFILES says (§9.1).
        and(guard, unblocked(pair.userId, pair.otherId), bothHuman(pair.userId, pair.otherId)) ??
          guard,
      ).onConflictDoUpdate({
        target: [pastOpponents.userId, pastOpponents.otherId],
        set: { lastFinishedAt: pair.lastFinishedAt },
      }),
    ),
    ...(writes.inertBlockedBy === undefined
      ? []
      : [
          db
            .update(gamePlayers)
            .set({ delivery: "inert" })
            .where(
              and(
                eq(gamePlayers.gameId, gameId),
                eq(gamePlayers.state, "invited"),
                inArray(gamePlayers.delivery, ["normal", "hidden"]),
                sql`${gamePlayers.userId} IN (SELECT ${blocks.blockedId} FROM ${blocks} WHERE ${blocks.blockerId} = ${writes.inertBlockedBy.userId})`,
                guard,
              ),
            ),
        ]),
    ...(writes.deleteJoinLink === true
      ? [db.delete(joinLinks).where(and(eq(joinLinks.gameId, gameId), guard))]
      : []),
  ];
  return [first, ...dependent];
}
