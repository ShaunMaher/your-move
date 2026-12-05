/**
 * Who a child plays with (docs/spec/06-auth.md §9.6) and what a game with a child does about a
 * pair that isn't allowed (§9.7 rules 4–5, 03 §5.2's household guard): the one place allowed() is
 * judged, for creation, rematch, accept, Start and a block's lobby effects alike.
 *
 * Until household links exist (alpha A35), allowed(c, y) holds only within c's own household: `y`
 * is c's managing adult or another child of theirs, with no block in either direction between any
 * of c and its adult and any of `y` and (for a child) its adult. Nothing here reads a setting: a
 * game with a child keeps its rules with `CHILD_PROFILES` off (§9.1).
 */
import type { BlockPair, GamePlayerRecord, UserRecord } from "../db/repositories.js";
import type { Blocked } from "../games/lifecycle.js";

/** What judging allowed() for a set of users reads: the users, their adults, and their blocks. */
export interface Household {
  /** The users judged and the managing adults of the children among them, by id. */
  readonly users: ReadonlyMap<string, UserRecord>;
  /** The blocks among all of those users (04 `blocks`), as read. */
  readonly blocks: readonly BlockPair[];
  /** {@link blocks} as a lookup either way round. */
  readonly blocked: Blocked;
}

/** A child's managing adult's id; null for anyone else. */
export function adultOf(user: Pick<UserRecord, "kind" | "ownerUserId">): string | null {
  return user.kind === "child" ? user.ownerUserId : null;
}

/** The ids whose blocks count for a person: their own and, for a child, its adult's (§9.6). */
function sideOf(user: UserRecord): string[] {
  const adult = adultOf(user);
  return adult === null ? [user.id] : [user.id, adult];
}

/** Whether a block lies, in either direction, between any of one side and any of the other. */
function blockedAcross(household: Household, a: readonly string[], b: readonly string[]): boolean {
  return a.some((x) => b.some((y) => x !== y && household.blocked(x, y)));
}

/**
 * allowed(c, y) (06 §9.6) for a child `c` and another account `y`: `y` is a person (never an AI
 * account), c's managing adult or a sibling, and no block lies between their sides. Household
 * links are A35's: until then no one outside the household is allowed.
 */
export function allowed(household: Household, child: UserRecord, other: UserRecord): boolean {
  const adult = adultOf(child);
  if (adult === null || other.id === child.id || other.kind === "agent") return false;
  const inHousehold = other.id === adult || adultOf(other) === adult;
  return inHousehold && !blockedAcross(household, sideOf(child), sideOf(other));
}

/**
 * Whether two users may share a game: allowed() where either is a child, judged from the child's
 * side; a pair with no child is not judged here (the block rules cover it). A user the read
 * didn't find (a deleted account) has no one to protect and stands in no pair.
 */
export function pairAllowed(household: Household, a: string, b: string): boolean {
  const first = household.users.get(a);
  const second = household.users.get(b);
  if (first === undefined || second === undefined) return true;
  if (first.kind === "child") return allowed(household, first, second);
  if (second.kind === "child") return allowed(household, second, first);
  return true;
}

/** Whether any of these users is a child profile: the game they're in is a game with a child. */
export function hasChild(household: Household, userIds: readonly string[]): boolean {
  return userIds.some((id) => household.users.get(id)?.kind === "child");
}

/** Rows holding a place in a lobby: invited or joined, with a user. */
function liveRows(players: readonly GamePlayerRecord[]): GamePlayerRecord[] {
  return players.filter(
    (row) => row.userId !== null && (row.state === "invited" || row.state === "joined"),
  );
}

/**
 * Whether `a` comes after `b` in joining order (06 §9.7 rule 5, as 02 §4 step 1 orders a block):
 * the later `joined_at`, a row never joined counting as later than any joined one; between two
 * equal there, the greater `user_id`.
 */
function joinsLater(a: GamePlayerRecord, b: GamePlayerRecord): boolean {
  const at = a.joinedAt ?? Number.POSITIVE_INFINITY;
  const bt = b.joinedAt ?? Number.POSITIVE_INFINITY;
  if (at !== bt) return at > bt;
  return (a.userId ?? "") > (b.userId ?? "");
}

/**
 * Which of a pair that isn't allowed counts as the blocker (06 §9.7 rule 5): the child; of two
 * children the lobby's creator, or, when neither created it, the later in joining order. The
 * blocker's lobby effect is then exactly a block's (06 §6.10): a creator removes the other's seat,
 * anyone else declines their own.
 */
function blockerOf(
  household: Household,
  a: GamePlayerRecord,
  b: GamePlayerRecord,
): GamePlayerRecord {
  const child = (row: GamePlayerRecord) =>
    row.userId !== null && household.users.get(row.userId)?.kind === "child";
  if (child(a) !== child(b)) return child(a) ? a : b;
  if (a.joinedVia === "creator") return a;
  if (b.joinedVia === "creator") return b;
  return joinsLater(a, b) ? a : b;
}

/**
 * Each pair of a lobby's live rows that allowed() refuses, in the order stored, with its blocker's
 * row (06 §9.7 rule 5) and the other's.
 */
function* disallowedPairs(
  household: Household,
  players: readonly GamePlayerRecord[],
): Generator<{ readonly blocker: GamePlayerRecord; readonly other: GamePlayerRecord }> {
  const rows = liveRows(players);
  for (const [i, a] of rows.entries()) {
    for (const b of rows.slice(i + 1)) {
      if (a.userId === null || b.userId === null || a.userId === b.userId) continue;
      if (pairAllowed(household, a.userId, b.userId)) continue;
      const blocker = blockerOf(household, a, b);
      yield { blocker, other: blocker === a ? b : a };
    }
  }
}

/**
 * The pairs of a lobby's rows that allowed() refuses, each as the block (blocker first) that
 * rule 5 treats it as. Fed to the lifecycle beside the real blocks, so an accept and a Start
 * handle a pair no longer allowed exactly as a block between them (06 §9.7 rule 4).
 */
export function disallowedAsBlocks(
  household: Household,
  players: readonly GamePlayerRecord[],
): BlockPair[] {
  return [...disallowedPairs(household, players)].map(({ blocker, other }) => ({
    blockerId: blocker.userId ?? "",
    blockedId: other.userId ?? "",
  }));
}

/** The first pair of a lobby's live rows that isn't allowed; null when every pair is. */
export function firstDisallowed(
  household: Household,
  players: readonly GamePlayerRecord[],
): { readonly blocker: GamePlayerRecord; readonly other: GamePlayerRecord } | null {
  for (const pair of disallowedPairs(household, players)) return pair;
  return null;
}

/**
 * The household guard's blocks (03 §5.2): for every pair the check judged in which one is a child,
 * each directed pair between the two sides (a child with its adult), so the transition's
 * statement 1 can require that none of them exists as a `blocks` row. The pairs judged are every
 * pair among `userIds`: the joined members and the one accepting or starting. Empty when no pair
 * has a child.
 */
export function householdGuard(household: Household, userIds: readonly string[]): BlockPair[] {
  const ids = [...new Set(userIds)];
  const keys = new Set<string>();
  const pairs: BlockPair[] = [];
  const add = (blockerId: string, blockedId: string) => {
    const key = `${blockerId} ${blockedId}`;
    if (blockerId === blockedId || keys.has(key)) return;
    keys.add(key);
    pairs.push({ blockerId, blockedId });
  };
  ids.forEach((a, i) => {
    for (const b of ids.slice(i + 1)) {
      const first = household.users.get(a);
      const second = household.users.get(b);
      if (first === undefined || second === undefined) continue;
      if (first.kind !== "child" && second.kind !== "child") continue;
      for (const x of sideOf(first)) {
        for (const y of sideOf(second)) {
          add(x, y);
          add(y, x);
        }
      }
    }
  });
  return pairs;
}

/**
 * Whether two users are one household: a child and its managing adult, or two children of one
 * adult (06 §9.6). `users` holds the two; anything else is not.
 */
export function sameHousehold(users: readonly UserRecord[]): boolean {
  const [a, b] = users;
  if (a === undefined || b === undefined || a.id === b.id) return false;
  const adultOfA = a.kind === "child" ? a.ownerUserId : null;
  const adultOfB = b.kind === "child" ? b.ownerUserId : null;
  return (
    (adultOfA !== null && (adultOfA === b.id || adultOfA === adultOfB)) ||
    (adultOfB !== null && adultOfB === a.id)
  );
}
