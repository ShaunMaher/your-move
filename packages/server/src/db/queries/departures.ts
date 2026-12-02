/**
 * The seats account deletion's step 2 takes a user out of (docs/spec/04-data-model.md §Account
 * deletion): a `lobby` row `invited` (whatever its delivery) or `joined`, and an `active` row
 * `playing`, in a game of an installed type and version (an orphaned game takes no transition,
 * 02 §7.3). One condition over `game_players` joined to `games`, shared by the list of games to
 * leave and the guard of a child's final deletion, so the two can't disagree.
 */
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";

import type { Database } from "../database.js";
import type { InstalledVersion } from "../repositories.js";
import { gamePlayers, games } from "../schema.js";

/** The `WHERE` of a held seat of `userId`; never true with nothing installed. */
export function heldSeat(userId: string, installed: readonly InstalledVersion[]): SQL {
  if (installed.length === 0) return sql`0`;
  return (
    and(
      eq(gamePlayers.userId, userId),
      or(
        and(eq(games.status, "lobby"), inArray(gamePlayers.state, ["invited", "joined"])),
        and(eq(games.status, "active"), eq(gamePlayers.state, "playing")),
      ),
      or(
        ...installed.map((pair) =>
          and(eq(games.gameType, pair.gameType), eq(games.gameVersion, pair.gameVersion)),
        ),
      ),
    ) ?? sql`0`
  );
}

/** True while `userId` holds no such seat: the final deletion's guard (04 step 2 before 3–5). */
export function holdsNoSeat(
  db: Database,
  userId: string,
  installed: readonly InstalledVersion[],
): SQL {
  const seat = db
    .select({ one: sql`1` })
    .from(gamePlayers)
    .innerJoin(games, eq(games.id, gamePlayers.gameId))
    .where(heldSeat(userId, installed));
  // Drizzle renders an embedded query in its own parentheses.
  return sql`NOT EXISTS ${seat}`;
}
