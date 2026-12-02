/**
 * The household gates' order and the strictest-field rule (06 §9.2, alpha A33). The routes' own
 * tests run the gates over HTTP; these pin what A33's routes can't reach yet: the consent gate of
 * an **adult** action about one child (A34's pairing code and A35's link routes use it).
 */
import type { Context } from "hono";
import { describe, expect, it } from "vitest";

import type { SessionRecord, UserRecord } from "../db/repositories.js";
import type { AppEnv } from "../platform.js";
import { LOCAL_ENV, testPlatform } from "../test-support.js";
import { type Gate, passGate, strictest } from "./gates.js";

const NOW = Date.UTC(2026, 0, 1);

function user(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: "sam",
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

function session(householdStepUpUntil: number | null): SessionRecord {
  return {
    id: "s",
    userId: "sam",
    tokenHash: "h",
    createdAt: NOW,
    lastSeenAt: NOW,
    expiresAt: NOW + 1,
    userAgent: null,
    householdStepUpUntil,
  };
}

/** Only `c.get("session")` is read before the step-up's own code check. */
function context(who: UserRecord, until: number | null): Context<AppEnv> {
  const active = { user: who, session: session(until), manager: null };
  return { get: () => active } as unknown as Context<AppEnv>;
}

const deps = {
  platform: testPlatform({ ...LOCAL_ENV, CHILD_PROFILES: "true" }),
  keys: () => Promise.reject(new Error("no code is verified here")),
};

const gate = (who: UserRecord, until: number | null, consentVersion?: string | null) =>
  passGate(deps, context(who, until), "adult", {
    purpose: "household",
    stepUpCode: undefined,
    ...(consentVersion === undefined ? {} : { consentVersion }),
  });

describe("strictest (06 §9.2)", () => {
  it.each<[Gate[], Gate]>([
    [[], "open"],
    [["open"], "open"],
    [["open", "onboarded"], "onboarded"],
    [["onboarded", "adult", "open"], "adult"],
  ])("%j takes %s", (gates, expected) => {
    expect(strictest(gates)).toBe(expected);
  });
});

describe("the adult gate's order (06 §9.2)", () => {
  it.each<[string, UserRecord, number | null, string | null | undefined, string | null]>([
    ["re-prompted", user({ ageAttestedMinAge: 12 }), NOW + 1, "1", "ONBOARDING_REQUIRED"],
    [
      "not adult-confirmed",
      user({ adultAttestedAge: null }),
      NOW + 1,
      "0",
      "ADULT_CONFIRMATION_REQUIRED",
    ],
    ["a consent to older wording", user(), NOW + 1, "0", "CONSENT_REQUIRED"],
    ["no consent stored", user(), NOW + 1, null, "CONSENT_REQUIRED"],
    [
      "no child's consent concerned, outside the window",
      user(),
      null,
      undefined,
      "STEP_UP_REQUIRED",
    ],
    ["a current consent, outside the window", user(), NOW, "1", "STEP_UP_REQUIRED"],
    ["a current consent, inside the window", user(), NOW + 1, "1", null],
  ])("%s", async (_what, who, until, consent, refusal) => {
    const outcome = gate(who, until, consent);
    if (refusal === null) await expect(outcome).resolves.toBeUndefined();
    else await expect(outcome).rejects.toMatchObject({ code: refusal });
  });
});
