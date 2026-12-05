/**
 * Reads what judging allowed() needs for a set of users (06 §9.6): the users, the managing adults
 * of the children among them, and the blocks among all of those, in three reads, all three for
 * any non-empty set, so the work never says whether one of them is a child (06 §9.7 rule 2).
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
  if (ids.length === 0) return { users, blocks: [], blocked: blockedBy([]) };
  // One id per user asked about, placeholders where no adult is to be read: the same reads, of the
  // same size, whoever is a child.
  const padded = [...adults, ...Array.from({ length: ids.length - adults.length }, () => "")];
  for (const adult of await repos.users.findByIds(padded)) users.set(adult.id, adult);
  const blocks = await repos.users.blocksAmong([...ids, ...padded]);
  return { users, blocks, blocked: blockedBy(blocks) };
}
