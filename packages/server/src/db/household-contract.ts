/**
 * The household half of the repository contract suite (docs/spec/06-auth.md §9.2, §9.3, §9.11;
 * alpha A33): an adult's child profiles, their two caps as guarded statements, the step-up window,
 * and a child profile's deletion around its game steps, run against every adapter. The database is
 * shared with other tests, so every check looks only at its own rows.
 */
import { describe, expect, it } from "vitest";

import { address } from "./auth-contract.js";
import type { Repositories, WindowBudget } from "./repositories.js";

const T0 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const LIVE = { expiresAfter: T0, createdAfter: T0 - 180 * DAY };
/** The installed game the seat guard looks at (an orphaned one never holds a deletion up). */
const INSTALLED = [{ gameType: "example", gameVersion: 1 }];

interface HouseholdTarget {
  readonly repos: Repositories;
  sql(statement: string, ...params: (string | number | null)[]): Promise<Record<string, unknown>[]>;
}

export function householdRepositoryContract(target: () => HouseholdTarget): void {
  const repos = (): Repositories => target().repos;
  const sql = async (statement: string, ...params: (string | number | null)[]) =>
    target().sql(statement, ...params);
  const count = async (statement: string, ...params: (string | number | null)[]) =>
    Number((await sql(statement, ...params))[0]?.["n"]);

  async function adult(): Promise<string> {
    const id = crypto.randomUUID();
    await repos().users.create({
      id,
      email: address(id),
      displayName: "Sam",
      ageAttestedAt: T0,
      ageAttestedMinAge: 13,
      adultAttestedAt: T0,
      adultAttestedAge: 18,
      onboardedAt: T0,
      createdAt: T0,
      updatedAt: T0,
    });
    return id;
  }

  /** The child-name budget of `adultId` in one fixed window, no previous one counted. */
  const names = (adultId: string, limit: number): WindowBudget => ({
    key: `CHILD_NAMES_30D:${adultId}`,
    windowStart: T0,
    previousWindowStart: T0 - 30 * DAY,
    previousWeight: 0.5,
    limit,
  });

  const caps = (adultId: string, maxLive = 6, nameLimit = 6) => ({
    maxLive,
    names: names(adultId, nameLimit),
  });

  async function create(adultId: string, displayName = "Leo", at = T0) {
    const id = crypto.randomUUID();
    const outcome = await repos().household.createChild(
      { id, adultId, displayName, consentVersion: "1", at },
      caps(adultId),
    );
    expect(outcome).toBe("created");
    return id;
  }

  async function session(userId: string): Promise<string> {
    const id = crypto.randomUUID();
    await repos().sessions.create({
      id,
      userId,
      tokenHash: crypto.randomUUID(),
      createdAt: T0,
      lastSeenAt: T0,
      expiresAt: T0 + DAY,
      userAgent: null,
    });
    return id;
  }

  const events = (userId: string, type: string) =>
    count("SELECT count(*) AS n FROM auth_events WHERE user_id = ? AND type = ?", userId, type);

  describe("household (06 §9.2, §9.3, alpha A33)", () => {
    it("creates a child profile onboarded, with its consent, and writes child_created", async () => {
      const sam = await adult();
      const leo = await create(sam, "Leo", T0 + 5);
      expect(await repos().users.findById(leo)).toMatchObject({
        kind: "child",
        ownerUserId: sam,
        email: null,
        displayName: "Leo",
        childConsentAt: T0 + 5,
        childConsentVersion: "1",
        onboardedAt: T0 + 5,
        deletionRequestedAt: null,
      });
      expect(await events(sam, "child_created")).toBe(1);
      await session(leo);
      expect(await repos().household.children(sam, LIVE)).toEqual([
        {
          id: leo,
          displayName: "Leo",
          settings: "{}",
          consentVersion: "1",
          createdAt: T0 + 5,
          deviceCount: 1,
        },
      ]);
    });

    it("lists and finds only the adult's own children not being deleted, oldest first", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await create(sam, "Leo", T0 + 1);
      const mia = await create(sam, "Mia", T0 + 2);
      const kids = await create(kim);
      expect((await repos().household.children(sam, LIVE)).map((c) => c.id)).toEqual([leo, mia]);
      expect(await repos().household.child(sam, kids, LIVE)).toBeNull();
      expect(await repos().household.child(kim, leo, LIVE)).toBeNull();
      expect(await repos().household.child(sam, sam, LIVE)).toBeNull();
      await repos().household.beginDeletion([mia], T0 + 3);
      expect(await repos().household.child(sam, mia, LIVE)).toBeNull();
      expect((await repos().household.children(sam, LIVE)).map((c) => c.id)).toEqual([leo]);
      expect(await repos().household.childMarks(sam)).toEqual([
        { id: leo, marked: false },
        { id: mia, marked: true },
      ]);
    });

    it("refuses a child past the live cap, also when created at once (08 T38)", async () => {
      const sam = await adult();
      const attempt = () =>
        repos().household.createChild(
          {
            id: crypto.randomUUID(),
            adultId: sam,
            displayName: "Leo",
            consentVersion: "1",
            at: T0,
          },
          caps(sam, 2),
        );
      const outcomes = await Promise.all([attempt(), attempt(), attempt(), attempt()]);
      expect(outcomes.filter((o) => o === "created")).toHaveLength(2);
      expect(outcomes.filter((o) => o === "too_many")).toHaveLength(2);
      expect(await count("SELECT count(*) AS n FROM users WHERE owner_user_id = ?", sam)).toBe(2);
      expect(await events(sam, "child_created")).toBe(2);
      // A child being deleted no longer counts toward the cap.
      const [first] = await repos().household.childMarks(sam);
      await repos().household.beginDeletion([first?.id ?? ""], T0);
      expect(await attempt()).toBe("created");
    });

    it("counts creations and renames as child names, a deleted child's included (08 T38)", async () => {
      const sam = await adult();
      const budget = names(sam, 3);
      const make = (displayName: string) =>
        repos().household.createChild(
          { id: crypto.randomUUID(), adultId: sam, displayName, consentVersion: "1", at: T0 },
          { maxLive: 6, names: budget },
        );
      expect(await make("Leo")).toBe("created");
      const leo = (await repos().household.childMarks(sam))[0]?.id;
      expect(
        await repos().household.renameChild(
          sam,
          leo ?? "",
          { displayName: "Ollie", at: T0 + 1 },
          budget,
        ),
      ).toBe("renamed");
      // The name stays counted when the child goes.
      await sql("DELETE FROM users WHERE id = ?", leo ?? "");
      expect(await make("Mia")).toBe("created");
      expect(await make("Ava")).toBe("names_limited");
      const mia = (await repos().household.childMarks(sam))[0]?.id;
      expect(
        await repos().household.renameChild(
          sam,
          mia ?? "",
          { displayName: "Bea", at: T0 + 2 },
          budget,
        ),
      ).toBe("limited");
      expect((await repos().users.findById(mia ?? ""))?.displayName).toBe("Mia");
      expect(await count("SELECT count(*) AS n FROM users WHERE owner_user_id = ?", sam)).toBe(1);
      // The previous window counts at its weight: 3 there × 0.5 + 1 fits 3, one more doesn't.
      const next = { ...budget, windowStart: T0 + 30 * DAY, previousWindowStart: T0 };
      expect(
        await repos().household.renameChild(
          sam,
          mia ?? "",
          { displayName: "Bea", at: T0 + 3 },
          next,
        ),
      ).toBe("renamed");
      expect(
        await repos().household.renameChild(
          sam,
          mia ?? "",
          { displayName: "Cy", at: T0 + 4 },
          next,
        ),
      ).toBe("limited");
    });

    it("renames and changes settings only for the managing adult", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await create(sam);
      expect(
        await repos().household.renameChild(
          kim,
          leo,
          { displayName: "Ollie", at: T0 + 1 },
          names(kim, 6),
        ),
      ).toBe("missing");
      await repos().household.setChildSettings(kim, leo, { notifications: true }, T0 + 1);
      await repos().household.renewConsent(kim, leo, "2", T0 + 1);
      expect(await repos().users.findById(leo)).toMatchObject({
        displayName: "Leo",
        settings: "{}",
        childConsentVersion: "1",
      });
      expect(
        await count(
          "SELECT count(*) AS n FROM rate_limits WHERE key = ?",
          `CHILD_NAMES_30D:${kim}`,
        ),
      ).toBe(0);
    });

    it("sets a child's settings key by key; notifications off deletes its subscriptions", async () => {
      const sam = await adult();
      const leo = await create(sam);
      await sql("UPDATE users SET settings = ? WHERE id = ?", '{"other":1}', leo);
      const device = await session(leo);
      const subscribe = () =>
        repos().pushSubscriptions.save(
          {
            id: crypto.randomUUID(),
            userId: leo,
            sessionId: device,
            endpoint: `https://push.example/${crypto.randomUUID()}`,
            p256dh: "p",
            auth: "a",
            createdAt: T0,
          },
          { maxPerUser: 10, live: LIVE },
        );
      await subscribe();
      await repos().household.setChildSettings(
        sam,
        leo,
        { notifications: true, theme: "dark" },
        T0,
      );
      expect(JSON.parse((await repos().users.findById(leo))?.settings ?? "")).toEqual({
        other: 1,
        notifications: true,
        theme: "dark",
      });
      const subscriptions = () =>
        count("SELECT count(*) AS n FROM push_subscriptions WHERE user_id = ?", leo);
      await repos().household.setChildSettings(sam, leo, { theme: "light" }, T0);
      expect(await subscriptions()).toBe(1);
      await repos().household.setChildSettings(sam, leo, { notifications: false }, T0);
      expect(JSON.parse((await repos().users.findById(leo))?.settings ?? "")).toEqual({
        other: 1,
        notifications: false,
        theme: "light",
      });
      expect(await subscriptions()).toBe(0);
    });

    it("stores a renewed consent's time and version", async () => {
      const sam = await adult();
      const leo = await create(sam);
      await repos().household.renewConsent(sam, leo, "2", T0 + 9);
      expect(await repos().users.findById(leo)).toMatchObject({
        childConsentAt: T0 + 9,
        childConsentVersion: "2",
      });
    });

    it("opens a session's household window, its own user's only", async () => {
      const sam = await adult();
      const kim = await adult();
      const mine = await session(sam);
      await repos().sessions.openHouseholdWindow(kim, mine, T0 + 600_000);
      const until = async () =>
        (await sql("SELECT household_step_up_until AS u FROM sessions WHERE id = ?", mine))[0]?.[
          "u"
        ];
      expect(await until()).toBeNull();
      await repos().sessions.openHouseholdWindow(sam, mine, T0 + 600_000);
      expect(Number(await until())).toBe(T0 + 600_000);
    });

    it("starts a deletion: marked once, sessions and pairing code gone", async () => {
      const sam = await adult();
      const leo = await create(sam);
      await session(leo);
      await sql(
        "INSERT INTO pairing_codes (child_id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        leo,
        crypto.randomUUID(),
        sam,
        T0,
        T0 + 600_000,
      );
      await repos().household.beginDeletion([leo], T0 + 1);
      await repos().household.beginDeletion([leo], T0 + 2);
      expect((await repos().users.findById(leo))?.deletionRequestedAt).toBe(T0 + 1);
      expect(await count("SELECT count(*) AS n FROM sessions WHERE user_id = ?", leo)).toBe(0);
      expect(await count("SELECT count(*) AS n FROM pairing_codes WHERE child_id = ?", leo)).toBe(
        0,
      );
    });

    it("finishes a started child deletion once, with both events", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await create(sam);
      await sql(
        "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
        leo,
        kim,
        T0,
      );
      // Not started: nothing happens.
      expect(
        await repos().household.finishChildDeletion({ id: leo, adultId: sam }, T0, INSTALLED),
      ).toBe(false);
      expect(await repos().users.findById(leo)).not.toBeNull();
      await repos().household.beginDeletion([leo], T0);
      expect(
        await repos().household.finishChildDeletion({ id: leo, adultId: sam }, T0 + 1, INSTALLED),
      ).toBe(true);
      expect(await repos().users.findById(leo)).toBeNull();
      expect(await count("SELECT count(*) AS n FROM blocks WHERE blocker_id = ?", leo)).toBe(0);
      expect(await events(sam, "child_deleted")).toBe(1);
      // The child's own event lost its user with the row (04 step 4).
      expect(await events(leo, "account_deleted")).toBe(0);
      expect(
        await repos().household.finishChildDeletion({ id: leo, adultId: sam }, T0 + 2, INSTALLED),
      ).toBe(false);
      expect(await events(sam, "child_deleted")).toBe(1);
      // Never an adult's row.
      await repos().household.beginDeletion([kim], T0);
      expect(
        await repos().household.finishChildDeletion({ id: kim, adultId: sam }, T0, INSTALLED),
      ).toBe(false);
      expect(await repos().users.findById(kim)).not.toBeNull();
    });

    it("lists unfinished deletions, children first", async () => {
      const sam = await adult();
      const leo = await create(sam);
      await repos().household.beginDeletion([sam], T0 - 10);
      await repos().household.beginDeletion([leo], T0 - 5);
      const pending = (await repos().household.pendingDeletions(1000)).filter((row) =>
        [sam, leo].includes(row.id),
      );
      expect(pending).toEqual([
        { id: leo, kind: "child", ownerUserId: sam, email: null },
        { id: sam, kind: "human", ownerUserId: null, email: address(sam) },
      ]);
    });
    it("adds a child only for a human adult who isn't suspended or being deleted (04)", async () => {
      const marked = await adult();
      await repos().household.beginDeletion([marked], T0);
      const suspended = await adult();
      await sql("UPDATE users SET suspended_at = ? WHERE id = ?", T0, suspended);
      const sam = await adult();
      const leo = await create(sam);
      for (const adultId of [marked, suspended, leo]) {
        await repos().household.createChild(
          { id: crypto.randomUUID(), adultId, displayName: "Kit", consentVersion: "1", at: T0 },
          caps(adultId),
        );
        expect(
          await count("SELECT count(*) AS n FROM users WHERE owner_user_id = ?", adultId),
        ).toBe(0);
        expect(await events(adultId, "child_created")).toBe(0);
      }
      expect(
        await count(
          "SELECT count(*) AS n FROM rate_limits WHERE key = ?",
          `CHILD_NAMES_30D:${marked}`,
        ),
      ).toBe(0);
    });

    it("answers a rename of a child being deleted as missing, writing nothing", async () => {
      const sam = await adult();
      const leo = await create(sam);
      await repos().household.beginDeletion([leo], T0);
      expect(
        await repos().household.renameChild(
          sam,
          leo,
          { displayName: "Ollie", at: T0 + 1 },
          names(sam, 6),
        ),
      ).toBe("missing");
      expect((await repos().users.findById(leo))?.displayName).toBe("Leo");
    });

    it("never finishes a child's deletion while it holds a seat in an installed game (04 step 2)", async () => {
      const sam = await adult();
      const leo = await create(sam);
      await repos().household.beginDeletion([leo], T0);
      const seat = async (
        gameType: string,
        status: "lobby" | "active",
        state: "joined" | "playing",
      ) => {
        const gameId = crypto.randomUUID();
        await repos().games.create(
          {
            id: gameId,
            gameType,
            gameVersion: 1,
            options: "{}",
            status,
            seats: 2,
            turnTimeoutDays: 3,
            seatOrder: "join",
            aiAssistance: "off",
            state: "{}",
            createdAt: T0,
            updatedAt: T0,
            lastActionAt: T0,
            ...(status === "active" ? { startedAt: T0 } : {}),
          },
          [{ id: crypto.randomUUID(), userId: leo, seat: 0, state, joinedAt: T0 }],
        );
        return gameId;
      };
      // An orphaned game's seat doesn't hold the deletion up; an installed one's does.
      await seat("gone-type", "active", "playing");
      const held = await seat("example", "lobby", "joined");
      expect(await repos().games.departures(leo, INSTALLED, 10)).toEqual([held]);
      expect(
        await repos().household.finishChildDeletion({ id: leo, adultId: sam }, T0, INSTALLED),
      ).toBe(false);
      expect(await repos().users.findById(leo)).not.toBeNull();
      expect(await events(sam, "child_deleted")).toBe(0);
      await sql(
        "UPDATE game_players SET state = 'out', out_reason = 'cancelled' WHERE game_id = ?",
        held,
      );
      expect(
        await repos().household.finishChildDeletion({ id: leo, adultId: sam }, T0, INSTALLED),
      ).toBe(true);
    });

    it("counts the deletions waiting since before a time (09 §5's alert)", async () => {
      const before = T0 - 400 * DAY;
      const waiting = await repos().household.stalledDeletions(before);
      const sam = await adult();
      await repos().household.beginDeletion([sam], before - 1);
      const kim = await adult();
      await repos().household.beginDeletion([kim], before);
      expect(await repos().household.stalledDeletions(before)).toBe(waiting + 1);
    });
  });
}
