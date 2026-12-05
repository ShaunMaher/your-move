/**
 * allowed() and its uses, own household first (docs/spec/06-auth.md §9.6, §9.7 rules 1, 4, 5,
 * 03 §5.2, alpha A36): who a child may play with, which of a pair that isn't allowed counts as the
 * blocker, the household guard's pairs, and who can be picked.
 */
import { describe, expect, it } from "vitest";

import type { BlockPair, GamePlayerRecord, UserRecord } from "../db/repositories.js";
import { blockedBy } from "../games/lifecycle.js";
import {
  allowed,
  disallowedAsBlocks,
  firstDisallowed,
  type Household,
  householdGuard,
  pairAllowed,
  sameHousehold,
} from "./allowed.js";
import { canBePicked, picksAllowedTogether, picksAllowedWithCreator } from "./picks.js";

const CONFIG = { minAge: 13, childProfiles: { adultAge: 18 } };

function user(id: string, overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id,
    kind: "human",
    email: null,
    emailId: null,
    displayName: id,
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

const kid = (id: string, adult: string, overrides: Partial<UserRecord> = {}) =>
  user(id, { kind: "child", ownerUserId: adult, ...overrides });

/** Sam's household (Leo, Mia), Kim's (Ana), and Bo, an adult with no children. */
const PEOPLE = [
  user("sam"),
  kid("leo", "sam"),
  kid("mia", "sam"),
  user("kim"),
  kid("ana", "kim"),
  user("bo"),
  user("bot", { kind: "agent", ownerUserId: "bo" }),
];

function household(blocks: readonly BlockPair[] = [], people = PEOPLE): Household {
  return {
    users: new Map(people.map((person) => [person.id, person])),
    blocks,
    blocked: blockedBy(blocks),
  };
}

const get = (h: Household, id: string): UserRecord => {
  const found = h.users.get(id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};

const block = (blockerId: string, blockedId: string): BlockPair => ({ blockerId, blockedId });

describe("allowed(c, y) before household links (06 §9.6)", () => {
  it.each<[string, string, readonly BlockPair[], boolean]>([
    ["the child's own adult", "sam", [], true],
    ["a sibling", "mia", [], true],
    ["another household's adult", "kim", [], false],
    ["another household's child", "ana", [], false],
    ["an adult with no children", "bo", [], false],
    ["an AI account", "bot", [], false],
    ["itself", "leo", [], false],
    ["its adult, who blocked it", "sam", [block("sam", "leo")], false],
    ["its adult, blocked by it either way round", "sam", [block("leo", "sam")], false],
    [
      "a sibling their adult blocked (the adult is on both sides)",
      "mia",
      [block("sam", "mia")],
      false,
    ],
    ["a sibling, with a block elsewhere", "mia", [block("sam", "bo")], true],
  ])("leo with %s: %s", (_what, other, blocks, expected) => {
    const h = household(blocks);
    expect(allowed(h, get(h, "leo"), get(h, other))).toBe(expected);
    expect(pairAllowed(h, "leo", other)).toBe(expected && other !== "leo");
  });

  it("judges a pair with no child as allowed (the block rules cover it), and an unknown user too", () => {
    const h = household([block("sam", "kim")]);
    expect(pairAllowed(h, "sam", "kim")).toBe(true);
    expect(pairAllowed(h, "leo", "gone")).toBe(true);
    // From either side of the pair.
    expect(pairAllowed(h, "kim", "leo")).toBe(false);
  });
});

function row(userId: string, overrides: Partial<GamePlayerRecord> = {}): GamePlayerRecord {
  return {
    id: `row-${userId}`,
    gameId: "game",
    seat: null,
    userId,
    inviteEmail: null,
    state: "joined",
    outReason: null,
    joinedVia: "invitation",
    delivery: "normal",
    removedAt: null,
    joinedAt: 1,
    toAct: 0,
    toActSince: null,
    actedOnce: 0,
    rank: null,
    score: null,
    lastSeenVersion: 0,
    lastNudgedAt: null,
    timeoutRemindersSent: 0,
    ...overrides,
  };
}

describe("a pair that isn't allowed, as a block (06 §9.7 rules 4–5)", () => {
  it("counts the child as the blocker of a pair with an adult, whoever wrote the block", () => {
    const h = household([block("sam", "leo")]);
    const rows = [row("sam", { joinedVia: "creator" }), row("leo")];
    expect(disallowedAsBlocks(h, rows)).toEqual([block("leo", "sam")]);
    expect(firstDisallowed(h, rows)?.blocker.userId).toBe("leo");
  });

  it("of two children, the creator; else the later in joining order; else the greater user_id", () => {
    // Sam blocked Leo, so Leo and Mia aren't allowed together (Sam is on both sides).
    const h = household([block("sam", "leo")]);
    const blockerOf = (rows: GamePlayerRecord[]) => firstDisallowed(h, rows)?.blocker.userId;
    expect(blockerOf([row("leo", { joinedVia: "creator" }), row("mia")])).toBe("leo");
    expect(blockerOf([row("leo"), row("mia", { joinedVia: "creator" })])).toBe("mia");
    expect(blockerOf([row("leo", { joinedAt: 5 }), row("mia", { joinedAt: 3 })])).toBe("leo");
    expect(blockerOf([row("leo", { joinedAt: 3 }), row("mia", { joinedAt: 5 })])).toBe("mia");
    // A row never joined counts as later than any joined one.
    expect(
      blockerOf([row("leo", { joinedAt: 9 }), row("mia", { state: "invited", joinedAt: null })]),
    ).toBe("mia");
    // Equal there: the greater user_id ("mia" > "leo").
    expect(blockerOf([row("leo", { joinedAt: 4 }), row("mia", { joinedAt: 4 })])).toBe("mia");
    expect(
      blockerOf([
        row("mia", { state: "invited", joinedAt: null }),
        row("leo", { state: "invited", joinedAt: null }),
      ]),
    ).toBe("mia");
  });

  it("looks only at rows still in the lobby", () => {
    const h = household([block("sam", "leo")]);
    const rows = [row("sam", { joinedVia: "creator" }), row("leo", { state: "declined" })];
    expect(disallowedAsBlocks(h, rows)).toEqual([]);
    expect(firstDisallowed(h, rows)).toBeNull();
  });
});

describe("the household guard's pairs (03 §5.2)", () => {
  it("names every directed pair between the two sides of each pair with a child", () => {
    const h = household();
    const key = (pairs: readonly BlockPair[]) =>
      pairs.map((pair) => `${pair.blockerId}>${pair.blockedId}`).sort();
    expect(key(householdGuard(h, ["sam", "leo"]))).toEqual(["leo>sam", "sam>leo"]);
    expect(key(householdGuard(h, ["leo", "mia"]))).toEqual(
      ["leo>mia", "mia>leo", "leo>sam", "sam>leo", "mia>sam", "sam>mia"].sort(),
    );
    // No child in the pair: nothing to guard.
    expect(householdGuard(h, ["sam", "bo"])).toEqual([]);
  });
});

describe("who can be picked into a game with a child (06 §9.6, §9.7 rule 1)", () => {
  it.each<[string, UserRecord, boolean]>([
    ["an onboarded, named adult", user("x"), true],
    ["an adult not yet onboarded", user("x", { onboardedAt: null }), false],
    ["a suspended adult", user("x", { suspendedAt: 1 }), false],
    ["a child", kid("x", "sam"), true],
    ["a suspended child", kid("x", "sam", { suspendedAt: 1 }), false],
    ["a child being deleted", kid("x", "sam", { deletionRequestedAt: 1 }), false],
    ["a child whose adult is suspended", kid("x", "suspended"), false],
    ["a child whose adult hasn't confirmed an adult", kid("x", "unconfirmed"), false],
    ["an AI account", user("x", { kind: "agent" }), false],
  ])("%s: %s", (_what, candidate, expected) => {
    const h = household(
      [],
      [
        ...PEOPLE,
        user("suspended", { suspendedAt: 1 }),
        user("unconfirmed", { adultAttestedAt: null, adultAttestedAge: null }),
        candidate,
      ],
    );
    expect(canBePicked(h, candidate, CONFIG)).toBe(expected);
  });

  it("can't pick a child with the setting off (06 §9.1)", () => {
    const h = household();
    expect(canBePicked(h, get(h, "leo"), { ...CONFIG, childProfiles: null })).toBe(false);
  });

  it("step 1: each pick against the creator, an adult pick a past opponent or a child's adult", () => {
    const h = household();
    const request = (creator: string, picks: string[], pastOpponents: string[] = []) =>
      picksAllowedWithCreator(
        h,
        {
          creator: get(h, creator),
          picks: picks.map((id) => h.users.get(id)),
          pastOpponents: new Set(pastOpponents),
        },
        CONFIG,
      );
    expect(request("sam", ["leo", "mia"])).toBe(true);
    expect(request("leo", ["sam", "mia"])).toBe(true);
    expect(request("sam", ["ana"])).toBe(false);
    expect(request("leo", ["kim"], ["kim"])).toBe(false);
    // An adult pick beside a child: the creator's past opponent passes step 1 (step 3 judges the
    // pair of invitees); anyone else doesn't.
    expect(request("sam", ["leo", "kim"], ["kim"])).toBe(true);
    expect(request("sam", ["leo", "kim"])).toBe(false);
    expect(request("sam", ["leo", "gone"])).toBe(false);
  });

  it("step 3: allowed() among the invitees themselves", () => {
    const h = household();
    expect(picksAllowedTogether(h, [get(h, "leo"), get(h, "mia")])).toBe(true);
    expect(picksAllowedTogether(h, [get(h, "leo"), get(h, "kim")])).toBe(false);
  });
});

describe("one household, for the block refusal before A35 (A36-P-4)", () => {
  it.each<[string, string, string, boolean]>([
    ["a child and its adult", "leo", "sam", true],
    ["an adult and their child", "sam", "leo", true],
    ["two children of one adult", "leo", "mia", true],
    ["a child and another household's adult", "leo", "kim", false],
    ["children of two households", "leo", "ana", false],
    ["two adults", "sam", "kim", false],
    ["a person and themself", "leo", "leo", false],
  ])("%s: %s", (_what, a, b, expected) => {
    const h = household();
    expect(sameHousehold([get(h, a), get(h, b)])).toBe(expected);
  });

  it("is false without both users", () => {
    expect(sameHousehold([user("sam")])).toBe(false);
  });
});
