/**
 * Child profiles (docs/spec/06-auth.md §9): a child's onboarding and suspension are its managing
 * adult's (§9.5, §9.11), as an AI account's are its owner's (§8), and to everyone else a child shows
 * as a person with no marker (§9.7 rule 7).
 */
import { ADULT_AGE_FLOOR } from "@your-move/shared";

import type { AppConfig } from "../config/parse.js";
import type { UserRecord } from "../db/repositories.js";
import { needsOnboarding } from "./onboarding.js";

/** The `kind` other people see of an account (06 §9.7 rule 7): a child profile is a person. */
export function shownKind(kind: UserRecord["kind"]): "human" | "agent" {
  return kind === "agent" ? "agent" : "human";
}

/** Whether a human's adult confirmation covers the current `ADULT_AGE` (06 §9.2). */
export function adultConfirmed(
  user: Pick<UserRecord, "adultAttestedAge">,
  adultAge: number,
): boolean {
  return user.adultAttestedAge !== null && user.adultAttestedAge >= adultAge;
}

/** The ages in force: `MIN_AGE` and `ADULT_AGE` (09 §1). */
export interface Ages {
  readonly minAge: number;
  readonly adultAge: number;
}

/**
 * Whether a child profile is paused (06 §9.5): its managing adult isn't onboarded or is
 * re-prompted (§5), isn't adult-confirmed for the current `ADULT_AGE` (§9.2), or is suspended or
 * being deleted. A paused child's `needsOnboarding` is true and the gated endpoints refuse it. An
 * adult that is missing, or isn't a human, pauses it too (04 invariant 8 says neither happens).
 */
export function childPaused(adult: UserRecord | null, ages: Ages): boolean {
  return (
    adult?.kind !== "human" ||
    needsOnboarding(adult, ages.minAge) ||
    !adultConfirmed(adult, ages.adultAge) ||
    adult.suspendedAt !== null ||
    adult.deletionRequestedAt !== null
  );
}

/** Whether an account is suspended (06 §9.11): a child also while its managing adult is. */
export function suspended(user: UserRecord, manager: UserRecord | null): boolean {
  return user.suspendedAt !== null || (manager !== null && manager.suspendedAt !== null);
}

/**
 * `needsOnboarding` of a signed-in account (05 `GET /api/v1/me`): a human's own (06 §5), a child
 * profile's derived from its managing adult (§9.5). Child sessions exist only while
 * `CHILD_PROFILES` is on (§9.1); `ADULT_AGE_FLOOR` stands in for `ADULT_AGE` otherwise.
 */
export function accountNeedsOnboarding(
  account: { readonly user: UserRecord; readonly manager: UserRecord | null },
  config: Pick<AppConfig, "minAge" | "childProfiles">,
): boolean {
  if (account.user.kind !== "child") return needsOnboarding(account.user, config.minAge);
  return childPaused(account.manager, {
    minAge: config.minAge,
    adultAge: config.childProfiles?.adultAge ?? ADULT_AGE_FLOOR,
  });
}
