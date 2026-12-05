/**
 * The pairing half of the repository contract suite (docs/spec/06-auth.md §9.4, §9.9, 08 T33,
 * T36; alpha A34): storing a pairing code, redeeming it in the one batch that signs the child in
 * (single use, the handover, the eviction), a child's devices and their sign-out, and the sweep of
 * expired codes, run against every adapter, races included. The
 * database is shared with other tests, so every check looks only at its own rows.
 */
import { describe, expect, it } from "vitest";

import { address } from "./auth-contract.js";
import type { PairingRedemption, Repositories } from "./repositories.js";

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

  function redemption(
    codeHash: string,
    overrides: Partial<PairingRedemption> = {},
  ): PairingRedemption {
    return {
      codeHash,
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

  const redeem = (codeHash: string, overrides: Partial<PairingRedemption> = {}) =>
    repos().household.redeemPairingCode(redemption(codeHash, overrides));

  /** Stores a fresh code for the child and redeems it at once. */
  const pair = async (
    adultId: string,
    childId: string,
    overrides: Partial<PairingRedemption> = {},
  ) => redeem(await store(adultId, childId), overrides);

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
      // The replaced code is gone: it signs nothing in.
      expect(await redeem(first)).toBeNull();
      expect(await sessionsOf(leo)).toBe(0);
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

    it("redeems a live code once, deleting it (08 T33: single use)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      expect((await redeem(code))?.childId).toBe(leo);
      expect(await codesOf(leo)).toBe(0);
      expect(await redeem(code)).toBeNull();
      expect(await redeem("unknown")).toBeNull();
      expect(await sessionsOf(leo)).toBe(1);
      expect(await events(leo, "child_paired")).toBe(1);
    });

    it("redeems nothing at or after expiry, and leaves the expired row for the sweep", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      expect(await redeem(code, { at: T0 + 10 * MINUTE })).toBeNull();
      expect([await codesOf(leo), await sessionsOf(leo)]).toEqual([1, 0]);
      expect((await redeem(code, { at: T0 + 10 * MINUTE - 1 }))?.childId).toBe(leo);
    });

    it("lets one of three redemptions of a code win (08 T33)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const code = await store(sam, leo);
      const redeemed = await Promise.all([redeem(code), redeem(code), redeem(code)]);
      expect(redeemed.filter((paired) => paired?.childId === leo)).toHaveLength(1);
      expect(redeemed.filter((paired) => paired === null)).toHaveLength(2);
      expect(await sessionsOf(leo)).toBe(1);
      expect(await events(leo, "child_paired")).toBe(1);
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
    ])(
      "signs nothing in while %s: the code kept, the carried session kept, nothing recorded",
      async (_case, who, set) => {
        const sam = await adult();
        const leo = await child(sam);
        const code = await store(sam, leo);
        const earlier = await session(sam);
        await sql(`UPDATE users SET ${set} WHERE id = ?`, who === "adult" ? sam : leo);
        expect(await redeem(code, { presentedTokenHash: await tokenOf(earlier) })).toBeNull();
        expect([await codesOf(leo), await sessionsOf(leo)]).toEqual([1, 0]);
        expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", earlier)).toBe(1);
        expect(await events(leo, "child_paired")).toBe(0);
      },
    );

    it("signs the child in: its session, child_paired with the IP hash, the adult to tell", async () => {
      const sam = await adult();
      const leo = await child(sam, "Leo");
      const redeemed = redemption(await store(sam, leo));
      expect(await repos().household.redeemPairingCode(redeemed)).toEqual({
        childId: leo,
        displayName: "Leo",
        adult: { id: sam, email: address(sam) },
        movedFrom: null,
      });
      expect(
        await sql(
          "SELECT user_id, token_hash, created_at, last_seen_at, expires_at, user_agent FROM sessions WHERE id = ?",
          redeemed.session.id,
        ),
      ).toEqual([
        {
          user_id: leo,
          token_hash: redeemed.session.tokenHash,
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
      const kim = await adult();
      const leo = await child(sam);
      const mia = await child(sam, "Mia");
      const ava = await child(kim, "Ava");
      // Whose session the device carried, and the managing adult to tell that it moved (08 T39):
      // none for a human's or the child's own, the other child's adult otherwise.
      for (const [owner, movedFrom] of [
        [sam, null],
        [leo, null],
        [mia, { id: sam, email: address(sam) }],
        [ava, { id: kim, email: address(kim) }],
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
        const paired = await pair(sam, leo, { presentedTokenHash: await tokenOf(earlier) });
        expect(paired?.movedFrom).toEqual(movedFrom);
        expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", earlier)).toBe(0);
        expect(
          await count("SELECT count(*) AS n FROM push_subscriptions WHERE session_id = ?", earlier),
        ).toBe(0);
      }
      // A carried token that matches no session ends nothing.
      const none = await pair(sam, leo, { presentedTokenHash: "no-such-session" });
      expect(none?.movedFrom).toBeNull();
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
      const redeemed = redemption(await store(sam, leo));
      await repos().household.redeemPairingCode(redeemed);
      const left = await sql("SELECT id FROM sessions WHERE user_id = ? ORDER BY id", leo);
      expect(left.map((row) => row["id"]).sort()).toEqual(
        [middle, newest, redeemed.session.id].sort(),
      );
      expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", dead)).toBe(0);
      expect(
        await count("SELECT count(*) AS n FROM push_subscriptions WHERE session_id = ?", oldest),
      ).toBe(0);
      // Ties keep the new session.
      const again = redemption(await store(sam, leo));
      await repos().household.redeemPairingCode(again);
      expect(await sessionsOf(leo)).toBe(3);
      expect(await count("SELECT count(*) AS n FROM sessions WHERE id = ?", again.session.id)).toBe(
        1,
      );
    });

    // A sign-out that starts after a redemption began must not leave the redeemed session behind:
    // either the redemption commits first and the sign-out ends its session, or the sign-out
    // deletes the code first and the redemption signs nothing in (06 §9.4, §9.9; A34 review P-1).
    it.each<[string, (adultId: string, childId: string) => Promise<void>]>([
      [
        "Sign out everywhere",
        (adultId, childId) => repos().household.signOutChildDevices(adultId, childId, T0 + MINUTE),
      ],
      [
        "logout-all's signOutChildren",
        (adultId) => repos().household.signOutChildren(adultId, T0 + MINUTE),
      ],
    ])("leaves no session when %s races a redemption", async (_case, signOut) => {
      for (let round = 0; round < 5; round += 1) {
        const sam = await adult();
        const leo = await child(sam);
        const code = await store(sam, leo);
        const redeeming = redeem(code);
        const signingOut = signOut(sam, leo);
        const [paired] = await Promise.all([redeeming, signingOut]);
        expect(await sessionsOf(leo)).toBe(0);
        expect(await codesOf(leo)).toBe(0);
        expect(await events(leo, "child_paired")).toBe(paired === null ? 0 : 1);
      }
      // And in each order, one after the other.
      const sam = await adult();
      const leo = await child(sam);
      expect(await pair(sam, leo)).not.toBeNull();
      await signOut(sam, leo);
      expect(await sessionsOf(leo)).toBe(0);
      const code = await store(sam, leo);
      await signOut(sam, leo);
      expect(await redeem(code)).toBeNull();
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

    it("signs every device of one child out and deletes its code, for its adult only, with one event", async () => {
      const sam = await adult();
      const kim = await adult();
      const leo = await child(sam);
      await session(leo);
      await session(leo);
      const mia = await child(sam, "Mia");
      await store(sam, leo);
      await store(sam, mia);
      await repos().household.signOutChildDevices(kim, leo, T0);
      expect([await sessionsOf(leo), await codesOf(leo)]).toEqual([2, 1]);
      expect(await events(kim, "child_device_signed_out")).toBe(0);
      await repos().household.signOutChildDevices(sam, leo, T0);
      // Its live code goes too (06 §9.9, A34 review S-3); a sibling's stays.
      expect([await sessionsOf(leo), await codesOf(leo), await codesOf(mia)]).toEqual([0, 0, 1]);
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
