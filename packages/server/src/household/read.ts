/**
 * Reads what judging allowed() needs for a set of users (06 §9.6): the users, the managing adults
 * of the children among them, and the blocks among all of those, in three reads.
 */
import type { Repositories, UserRecord } from "../db/repositories.js";
import { blockedBy } from "../games/lifecycle.js";
import { adultOf, type Household } from "./allowed.js";

export async function readHousehold(
  repos: Pick<Repositories, "users">,
  userIds: readonly string[],
): Promise<Household> {
  const ids = [...new Set(userIds)];
  const found = ids.length === 0 ? [] : await repos.users.findByIds(ids);
  const users = new Map<string, UserRecord>(found.map((user) => [user.id, user]));
  const adults = [...new Set(found.flatMap((user) => adultOf(user) ?? []))].filter(
    (id) => !users.has(id),
  );
  for (const adult of adults.length === 0 ? [] : await repos.users.findByIds(adults)) {
    users.set(adult.id, adult);
  }
  const everyone = [...users.keys()];
  const blocks = everyone.length < 2 ? [] : await repos.users.blocksAmong(everyone);
  return { users, blocks, blocked: blockedBy(blocks) };
}
