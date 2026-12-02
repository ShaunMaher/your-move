/** A child profile's derived state (06 §9.5, §9.7 rule 7, §9.11; alpha A32). */
import { describe, expect, it } from "vitest";

import type { UserRecord } from "../db/repositories.js";
import { accountNeedsOnboarding, childPaused, shownKind, suspended } from "./children.js";

const AGES = { minAge: 13, adultAge: 18 };

function user(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: crypto.randomUUID(),
    kind: "human",
    email: null,
    emailId: null,
    displayName: "Sam",
    ownerUserId: null,
    settings: "{}",
    ageAttestedAt: 0,
    ageAttestedMinAge: 13,
    adultAttestedAt: 0,
    adultAttestedAge: 18,
    childConsentAt: null,
    childConsentVersion: null,
    onboardedAt: 0,
    suspendedAt: null,
    deletionRequestedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("childPaused", () => {
  it.each<[string, UserRecord | null, boolean]>([
    ["an onboarded, adult-confirmed human", user(), false],
    ["no adult at all", null, true],
    ["an AI account", user({ kind: "agent" }), true],
    ["another child", user({ kind: "child" }), true],
    ["an adult confirmed for a lower ADULT_AGE", user({ adultAttestedAge: 17 }), true],
    ["an adult re-prompted after a MIN_AGE rise", user({ ageAttestedMinAge: 12 }), true],
    ["a suspended adult", user({ suspendedAt: 1 }), true],
    ["an adult being deleted", user({ deletionRequestedAt: 1 }), true],
  ])("with %s: %s", (_what, adult, paused) => {
    expect(childPaused(adult, AGES)).toBe(paused);
  });
});

describe("accountNeedsOnboarding", () => {
  it("judges a human by their own answers and a child by its adult's", () => {
    const config = { minAge: 13, childProfiles: { adultAge: 18 } };
    const child = user({ kind: "child", ageAttestedMinAge: null, adultAttestedAge: null });
    expect(accountNeedsOnboarding({ user: user(), manager: null }, config)).toBe(false);
    expect(accountNeedsOnboarding({ user: child, manager: user() }, config)).toBe(false);
    expect(
      accountNeedsOnboarding({ user: child, manager: user({ onboardedAt: null }) }, config),
    ).toBe(true);
    // With the setting off no child session gets this far; the floor stands in for ADULT_AGE.
    expect(
      accountNeedsOnboarding(
        { user: child, manager: user({ adultAttestedAge: 17 }) },
        { minAge: 13, childProfiles: null },
      ),
    ).toBe(true);
  });
});

describe("suspended", () => {
  it("is the account's own suspension, or its managing adult's", () => {
    expect(suspended(user(), null)).toBe(false);
    expect(suspended(user({ suspendedAt: 1 }), null)).toBe(true);
    expect(suspended(user({ kind: "child" }), user({ suspendedAt: 1 }))).toBe(true);
    expect(suspended(user({ kind: "child" }), user())).toBe(false);
  });
});

describe("shownKind", () => {
  it("shows a child as a person (06 §9.7 rule 7)", () => {
    expect([shownKind("human"), shownKind("agent"), shownKind("child")]).toEqual([
      "human",
      "agent",
      "human",
    ]);
  });
});
