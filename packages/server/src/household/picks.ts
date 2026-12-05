/**
 * Who can be picked into a game with a child (docs/spec/06-auth.md §9.6 "Who can be picked",
 * §9.7 rule 1): the eligibility every pick needs, and the three-step order of a create request
 * with a child, so a refused request answers nothing about the invitees' ties with each other.
 */
import { childPaused, suspended } from "../accounts/children.js";
import type { AppConfig } from "../config/parse.js";
import type { UserRecord } from "../db/repositories.js";
import { adultOf, type Household, pairAllowed } from "./allowed.js";

/**
 * Whether someone can be picked at all (06 §9.6): an adult onboarded, named, neither suspended
 * nor being deleted (as §6.1's past opponents); a child not suspended, being deleted or paused
 * (§9.4), and only while `CHILD_PROFILES` is on (§9.1). Never an AI account (M8 seats them).
 */
export function canBePicked(
  household: Household,
  user: UserRecord,
  config: Pick<AppConfig, "minAge" | "childProfiles">,
): boolean {
  if (user.kind === "human") {
    return (
      user.onboardedAt !== null &&
      user.displayName !== null &&
      user.suspendedAt === null &&
      user.deletionRequestedAt === null
    );
  }
  if (user.kind !== "child" || config.childProfiles === null) return false;
  const adultId = adultOf(user);
  const adult = adultId === null ? null : (household.users.get(adultId) ?? null);
  const ages = { minAge: config.minAge, adultAge: config.childProfiles.adultAge };
  return !suspended(user, adult) && user.deletionRequestedAt === null && !childPaused(adult, ages);
}

/** A create request with a child, as rule 1 judges it. */
export interface ChildRequest {
  readonly creator: UserRecord;
  /** The picked users, in request order; a missing id is `undefined`. */
  readonly picks: readonly (UserRecord | undefined)[];
  /** Which adult picks are the creator's pickable past opponents (06 §6.1). */
  readonly pastOpponents: ReadonlySet<string>;
}

/**
 * Rule 1's step 1 (06 §9.7): each pick is one the creator may pick: someone who can be picked at
 * all, allowed with the creator where either is a child, and, for an adult, the creator's past
 * opponent or the managing adult of a child in the request (a link with the creator's household
 * once A35 builds links). False refuses the request with `400 INVALID_INVITEES`.
 */
export function picksAllowedWithCreator(
  household: Household,
  request: ChildRequest,
  config: Pick<AppConfig, "minAge" | "childProfiles">,
): boolean {
  const { creator, picks, pastOpponents } = request;
  const adultsOfChildren = new Set(
    [creator, ...picks].flatMap((user) => (user === undefined ? [] : (adultOf(user) ?? []))),
  );
  return picks.every((pick) => {
    if (pick === undefined || !canBePicked(household, pick, config)) return false;
    if (!pairAllowed(household, creator.id, pick.id)) return false;
    return pick.kind !== "human" || pastOpponents.has(pick.id) || adultsOfChildren.has(pick.id);
  });
}

/** Rule 1's step 3: allowed() among the invitees themselves, pairs without the creator. */
export function picksAllowedTogether(household: Household, picks: readonly UserRecord[]): boolean {
  return picks.every((a, i) => picks.slice(i + 1).every((b) => pairAllowed(household, a.id, b.id)));
}
