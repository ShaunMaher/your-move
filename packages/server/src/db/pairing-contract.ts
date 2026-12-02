/**
 * The pairing half of the repository contract suite (docs/spec/06-auth.md §9.4, §9.9, 08 T33,
 * T36; alpha A34): storing a pairing code, taking it with the one guarded delete that makes it
 * single use, signing the child in with the handover and the eviction, a child's devices and their
 * sign-out, and the sweep of expired codes, run against every adapter, races included. The
 * database is shared with other tests, so every check looks only at its own rows.
 */
import { describe, expect, it } from "vitest";

import { address } from "./auth-contract.js";
import type { DevicePairing, Repositories } from "./repositories.js";

const T0 = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
const DAY = 86_400_000;
const LIVE = { expiresAfter: T0, createdAfter: T0 - 180 * DAY };
const AGES = { minAge: 13, adultAge: 18 };

interface PairingTarget {
  readonly repos: Repositories;
  sql(statement: string, ...params: (string | number | null)[]): Promise<Record<string, unknown>[]>;
}

export function pairingRepositoryContract(target: () => PairingTarget): void {
  const repos = (): Repositories => target().repos;
  const sql = async (statement: string, ...params: (string | number | null)[]) =>
    target().sql(statement, ...params);
  const count = async (statement: string, ...params: (string | number | null)[]) =>
    Number((await sql(statement, ...params))[0]?.["n"]);
  const events = (userId: string, type: string) =>
    count("SELECT count(*) AS n FROM auth_events WHERE user_id = ? AND type = ?", userId, type);
  const sessionsOf = (userId: string) =>
    count("SELECT count(*) AS n FROM sessions WHERE user_id = ?", userId);
  const codesOf = (childId: string) =>
    count("SELECT count(*) AS n FROM pairing_codes WHERE child_id = ?", childId);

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

  async function child(adultId: string, displayName = "Leo"): Promise<string> {
    const id = crypto.randomUUID();
    const outcome = await repos().household.createChild(
      { id, adultId, displayName, consentVersion: "1", at: T0 },
      {
        maxLive: 6,
        names: {
          key: `CHILD_NAMES_30D:${adultId}`,
          windowStart: T0,
          previousWindowStart: T0 - 30 * DAY,
          previousWeight: 0,
          limit: 100,
        },
      },
    );
    expect(outcome).toBe("created");
    return id;
  }

  async function session(userId: string, lastSeenAt = T0, expiresAt = T0 + DAY): Promise<string> {
    const id = crypto.randomUUID();
    await repos().sessions.create({
      id,
      userId,
      tokenHash: crypto.randomUUID(),
      createdAt: Math.min(lastSeenAt, T0),
      lastSeenAt,
      expiresAt,
      userAgent: "Test browser",
    });
    return id;
  }

  const tokenOf = async (sessionId: string) =>
    String((await sql("SELECT token_hash AS t FROM sessions WHERE id = ?", sessionId))[0]?.["t"]);

  /** Stores a code for `childId` made at `at`, live for 10 minutes; answers its hash. */
  async function store(adultId: string, childId: string, at = T0): Promise<string> {
    const codeHash = crypto.randomUUID();
    const stored = await repos().household.storePairingCode({
      childId,
      adultId,
      codeHash,
      at,
      expiresAt: at + 10 * MINUTE,
    });
    expect(stored).toBe(true);
    return codeHash;
  }

  function pairing(childId: string, overrides: Partial<DevicePairing> = {}): DevicePairing {
    return {
      childId,
      at: T0 + MINUTE,
      ages: AGES,
      session: {
        id: crypto.randomUUID(),
        tokenHash: crypto.randomUUID(),
        expiresAt: T0 + 30 * DAY,
        userAgent: "Child's tablet",
      },
      presentedTokenHash: null,
      maxSessions: 3,
      ipHash: "ip-hash",
      ...overrides,
    };
  }

  describe("pairing codes and child devices (06 §9.4, §9.9, alpha A34)", () => {
    it("stores one code per child, replacing the last, with child_pairing_code_created", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const first = await store(sam, leo);
      const second = await store(sam, leo, T0 + MINUTE);
      expect(
        await sql(
          "SELECT code_hash, created_by, created_at, expires_at FROM pairing_codes WHERE child_id = ?",
          leo,
        ),
      ).toEqual([
        {
          code_hash: second,
          created_by: sam,
          created_at: T0 + MINUTE,
          expires_at: T0 + 11 * MINUTE,
        },
      ]);
      expect(first).not.toBe(second);
      expect(await events(sam, "child_pairing_code_created")).toBe(2);
      // The replaced code is gone: it takes nothing.
      expect(await repos().household.takePairingCode(first, T0 + MINUTE, AGES)).toBeNull();
    });

    it("stores a code only for the adult's own child not being deleted", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await child(sam);
      const attempt = (adultId: string) =>
        repos().household.storePairingCode({
          childId: leo,
          adultId,
          codeHash: crypto.randomUUID(),
          at: T0,
          expiresAt: T0 + 10 * MINUTE,
        });
      expect(await attempt(kim)).toBe(false);
      await repos().household.beginDeletion([leo], T0);
      expect(await attempt(sam)).toBe(false);
      expect(await codesOf(leo)).toBe(0);
      expect(await events(kim, "child_pairing_code_created")).toBe(0);
      expect(await events(sam, "child_pairing_code_created")).toBe(0);
    });

    it("takes a live code once, deleting it (08 T33: single use)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      expect(await repos().household.takePairingCode(code, T0 + MINUTE, AGES)).toBe(leo);
      expect(await codesOf(leo)).toBe(0);
      expect(await repos().household.takePairingCode(code, T0 + MINUTE, AGES)).toBeNull();
      expect(await repos().household.takePairingCode("unknown", T0, AGES)).toBeNull();
    });

    it("takes nothing at or after expiry, and leaves the expired row for the sweep", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      expect(await repos().household.takePairingCode(code, T0 + 10 * MINUTE, AGES)).toBeNull();
      expect(await codesOf(leo)).toBe(1);
      expect(await repos().household.takePairingCode(code, T0 + 10 * MINUTE - 1, AGES)).toBe(leo);
    });

    it("lets one of two redemptions of a code win (08 T33)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      const taken = await Promise.all([
        repos().household.takePairingCode(code, T0 + MINUTE, AGES),
        repos().household.takePairingCode(code, T0 + MINUTE, AGES),
        repos().household.takePairingCode(code, T0 + MINUTE, AGES),
      ]);
      expect(taken.filter((id) => id === leo)).toHaveLength(1);
      expect(taken.filter((id) => id === null)).toHaveLength(2);
    });

    it.each<[string, string, string]>([
      ["the adult isn't onboarded", "adult", "onboarded_at = NULL"],
      ["the adult is re-prompted after a MIN_AGE rise", "adult", "age_attested_min_age = 12"],
      ["the adult's confirmation is below ADULT_AGE", "adult", "adult_attested_age = 17"],
      ["the adult never confirmed being an adult", "adult", "adult_attested_age = NULL"],
      ["the adult is suspended", "adult", `suspended_at = ${String(T0)}`],
      ["the adult is being deleted", "adult", `deletion_requested_at = ${String(T0)}`],
      ["the child is suspended", "child", `suspended_at = ${String(T0)}`],
      ["the child is being deleted", "child", `deletion_requested_at = ${String(T0)}`],
    ])("takes nothing while %s, and keeps the code (06 §9.4)", async (_case, who, set) => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      await sql(`UPDATE users SET ${set} WHERE id = ?`, who === "adult" ? sam : leo);
      expect(await repos().household.takePairingCode(code, T0 + MINUTE, AGES)).toBeNull();
      expect(await codesOf(leo)).toBe(1);
    });

    it("signs the child in: its session, child_paired with the IP hash, the child back", async () => {
      const sam = await adult();
      const leo = await child(sam, "Leo");
      const paired = pairing(leo);
      expect(await repos().household.pairDevice(paired)).toEqual({
        displayName: "Leo",
        adultId: sam,
        endedUserId: null,
      });
      expect(
        await sql(
          "SELECT user_id, token_hash, created_at, last_seen_at, expires_at, user_agent FROM sessions WHERE id = ?",
          paired.session.id,
        ),
      ).toEqual([
        {
          user_id: leo,
          token_hash: paired.session.tokenHash,
          created_at: T0 + MINUTE,
          last_seen_at: T0 + MINUTE,
          expires_at: T0 + 30 * DAY,
          user_agent: "Child's tablet",
        },
      ]);
      expect(
        await sql(
          "SELECT ip_hash FROM auth_events WHERE user_id = ? AND type = 'child_paired'",
          leo,
        ),
      ).toEqual([{ ip_hash: "ip-hash" }]);
    });

    it("ends the session the device carried, whoever's, with its push subscription (08 T36)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const mia = await child(sam, "Mia");
      for (const [owner, expected] of [
        [sam, sam],
        [mia, mia],
        [leo, leo],
      ] as const) {
        const earlier = await session(owner);
        await repos().pushSubscriptions.save(
          {
            id: crypto.randomUUID(),
            userId: owner,
            sessionId: earlier,
            endpoint: `https://push.example/${crypto.randomUUID()}`,
            p256dh: "p",
            auth: "a",
            createdAt: T0,
          },
          { maxPerUser: 10, live: LIVE },
        );
        const paired = await repos().household.pairDevice(
          pairing(leo, { presentedTokenHash: await tokenOf(earlier) }),
        );
        expect(paired?.endedUserId).toBe(expected);
        expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", earlier)).toBe(0);
        expect(
          await count("SELECT count(*) AS n FROM push_subscriptions WHERE session_id = ?", earlier),
        ).toBe(0);
      }
      // A carried token that matches no session ends nothing.
      const none = await repos().household.pairDevice(
        pairing(leo, { presentedTokenHash: "no-such-session" }),
      );
      expect(none?.endedUserId).toBeNull();
    });

    it("keeps 3 devices: a fourth evicts the least recently seen with its subscription (06 §9.4)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const oldest = await session(leo, T0 - 3 * DAY);
      const middle = await session(leo, T0 - 2 * DAY);
      const newest = await session(leo, T0 - DAY);
      // A dead one goes too, though it was seen most recently.
      const dead = await session(leo, T0, T0);
      await repos().pushSubscriptions.save(
        {
          id: crypto.randomUUID(),
          userId: leo,
          sessionId: oldest,
          endpoint: `https://push.example/${crypto.randomUUID()}`,
          p256dh: "p",
          auth: "a",
          createdAt: T0,
        },
        { maxPerUser: 10, live: LIVE },
      );
      const paired = pairing(leo);
      await repos().household.pairDevice(paired);
      const left = await sql("SELECT id FROM sessions WHERE user_id = ? ORDER BY id", leo);
      expect(left.map((row) => row["id"]).sort()).toEqual(
        [middle, newest, paired.session.id].sort(),
      );
      expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", dead)).toBe(0);
      expect(
        await count("SELECT count(*) AS n FROM push_subscriptions WHERE session_id = ?", oldest),
      ).toBe(0);
      // Ties keep the new session.
      const again = pairing(leo, { at: T0 + MINUTE });
      await repos().household.pairDevice(again);
      expect(await sessionsOf(leo)).toBe(3);
      expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", again.session.id)).toBe(
        1,
      );
    });

    it("signs nothing in, ends nothing and records nothing once the child isn't eligible", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const earlier = await session(sam);
      const code = await store(sam, leo);
      expect(await repos().household.takePairingCode(code, T0 + MINUTE, AGES)).toBe(leo);
      // A deletion starting between the take and the sign-in (redemption against deletion).
      await repos().household.beginDeletion([leo], T0 + MINUTE);
      const paired = pairing(leo, { presentedTokenHash: await tokenOf(earlier) });
      expect(await repos().household.pairDevice(paired)).toBeNull();
      expect(await sessionsOf(leo)).toBe(0);
      expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", earlier)).toBe(1);
      expect(await events(leo, "child_paired")).toBe(0);
    });

    it("races a redemption against signing every device out: no session outlives both", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      const childId = await repos().household.takePairingCode(code, T0 + MINUTE, AGES);
      expect(childId).toBe(leo);
      const paired = pairing(leo);
      await Promise.all([
        repos().household.pairDevice(paired),
        repos().household.signOutChildDevices(sam, leo, T0 + MINUTE),
      ]);
      // Either order is a consistent end: signed out after, or signed in after the sign-out.
      const sessions = await sessionsOf(leo);
      expect([0, 1]).toContain(sessions);
      expect(await events(leo, "child_paired")).toBe(1);
      expect(await events(sam, "child_device_signed_out")).toBe(1);
      // Signing out once more always leaves nothing.
      await repos().household.signOutChildDevices(sam, leo, T0 + 2 * MINUTE);
      expect(await sessionsOf(leo)).toBe(0);
    });

    it("lists a child's live devices, most recently seen first, for its adult only", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await child(sam);
      const older = await session(leo, T0 - DAY, T0 + DAY);
      const newer = await session(leo, T0, T0 + DAY);
      await session(leo, T0, T0);
      expect(await repos().household.childDevices(sam, leo, LIVE)).toEqual([
        { id: newer, createdAt: T0, lastSeenAt: T0, userAgent: "Test browser" },
        { id: older, createdAt: T0 - DAY, lastSeenAt: T0 - DAY, userAgent: "Test browser" },
      ]);
      expect(await repos().household.childDevices(kim, leo, LIVE)).toEqual([]);
    });

    it("signs one device out for its child's adult only, with child_device_signed_out", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await child(sam);
      const mia = await child(sam, "Mia");
      const device = await session(leo);
      const other = await session(mia);
      const own = await session(sam);
      expect(await repos().household.signOutChildDevice(kim, leo, device, T0)).toBe(false);
      expect(await repos().household.signOutChildDevice(sam, leo, other, T0)).toBe(false);
      expect(await repos().household.signOutChildDevice(sam, leo, own, T0)).toBe(false);
      expect(await events(sam, "child_device_signed_out")).toBe(0);
      expect(await repos().household.signOutChildDevice(sam, leo, device, T0)).toBe(true);
      expect(await repos().household.signOutChildDevice(sam, leo, device, T0)).toBe(false);
      expect(await sessionsOf(leo)).toBe(0);
      expect(await sessionsOf(mia)).toBe(1);
      expect(await sessionsOf(sam)).toBe(1);
      expect(await events(sam, "child_device_signed_out")).toBe(1);
    });

    it("signs every device of one child out, for its adult only, with one event", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await child(sam);
      await session(leo);
      await session(leo);
      await repos().household.signOutChildDevices(kim, leo, T0);
      expect(await sessionsOf(leo)).toBe(2);
      expect(await events(kim, "child_device_signed_out")).toBe(0);
      await repos().household.signOutChildDevices(sam, leo, T0);
      expect(await sessionsOf(leo)).toBe(0);
      expect(await events(sam, "child_device_signed_out")).toBe(1);
    });

    it("signs out every child's devices and deletes their live codes (logout-all, 06 §9.9)", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await child(sam);
      const mia = await child(sam, "Mia");
      const kims = await child(kim, "Ava");
      await session(leo);
      await session(mia);
      await session(kims);
      await session(sam);
      await store(sam, leo);
      await store(kim, kims);
      await repos().household.signOutChildren(sam, T0);
      expect([await sessionsOf(leo), await sessionsOf(mia), await codesOf(leo)]).toEqual([0, 0, 0]);
      // Its own session is logout-all's to end; another household's are untouched.
      expect([await sessionsOf(sam), await sessionsOf(kims), await codesOf(kims)]).toEqual([
        1, 1, 1,
      ]);
      expect(await events(sam, "child_device_signed_out")).toBe(1);
      // An adult who manages no child: nothing, and no event.
      const ann = await adult();
      await repos().household.signOutChildren(ann, T0);
      expect(await events(ann, "child_device_signed_out")).toBe(0);
    });

    it("deletes expired codes, oldest first, up to the limit (03 §8)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const mia = await child(sam, "Mia");
      const ava = await child(sam, "Ava");
      // Far in the past, so other tests' codes aren't due before these.
      const past = T0 - 400 * DAY;
      await store(sam, leo, past);
      await store(sam, mia, past + 1);
      await store(sam, ava, T0);
      const due = past + 10 * MINUTE + 1;
      expect(await repos().household.deleteExpiredPairingCodes(due, 1)).toBe(1);
      expect([await codesOf(leo), await codesOf(mia)]).toEqual([0, 1]);
      expect(await repos().household.deleteExpiredPairingCodes(due, 10)).toBeGreaterThanOrEqual(1);
      expect([await codesOf(mia), await codesOf(ava)]).toEqual([0, 1]);
    });
  });
}
