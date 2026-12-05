/**
 * Games with a child, in the repository contract suite (docs/spec/06-auth.md §9.6–§9.10, 03 §5.2,
 * alpha A36), run against every adapter: the household guard on a transition, no past opponents
 * for a pair with a child, the lobbies a block changes through a household, a block of a child,
 * a child's push subscriptions behind the setting and `notifications`, and the public summary of
 * a child's games for its managing adult. The database is shared with other tests, so every
 * check looks only at its own rows.
 */
import { describe, expect, it } from "vitest";

import { liveSessionCutoffs } from "../auth/session.js";
import { address } from "./auth-contract.js";
import type { NewGame, NewGamePlayer, Repositories } from "./repositories.js";

const T0 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const LIVE = liveSessionCutoffs(T0);
const INSTALLED = [{ gameType: "contract", gameVersion: 1 }];

interface ChildGamesTarget {
  readonly repos: Repositories;
  sql(statement: string, ...params: (string | number | null)[]): Promise<Record<string, unknown>[]>;
}

function newGame(overrides: Partial<NewGame> = {}): NewGame {
  return {
    id: crypto.randomUUID(),
    gameType: "contract",
    gameVersion: 1,
    options: "{}",
    status: "lobby",
    seats: 4,
    turnTimeoutDays: 3,
    seatOrder: "join",
    aiAssistance: "off",
    lastActionAt: T0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function row(userId: string, overrides: Partial<NewGamePlayer> = {}): NewGamePlayer {
  return { id: crypto.randomUUID(), userId, state: "joined", joinedAt: T0, ...overrides };
}

const invited = (userId: string): NewGamePlayer =>
  row(userId, { state: "invited", joinedAt: null });

export function childGamesRepositoryContract(target: () => ChildGamesTarget): void {
  const repos = (): Repositories => target().repos;
  const sql = async (statement: string, ...params: (string | number | null)[]) =>
    target().sql(statement, ...params);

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

  async function child(managedBy: string, settings: Record<string, unknown> = {}): Promise<string> {
    const id = crypto.randomUUID();
    await repos().users.create({
      id,
      kind: "child",
      ownerUserId: managedBy,
      displayName: "Leo",
      settings: JSON.stringify(settings),
      childConsentAt: T0,
      childConsentVersion: "1",
      onboardedAt: T0,
      createdAt: T0,
      updatedAt: T0,
    });
    return id;
  }

  const block = (blockerId: string, blockedId: string) =>
    sql(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
      blockerId,
      blockedId,
      T0,
    );

  async function lobby(rows: readonly NewGamePlayer[], overrides: Partial<NewGame> = {}) {
    const game = newGame(overrides);
    await repos().games.create(game, [...rows]);
    return game.id;
  }

  describe("games with a child (06 §9.7, alpha A36)", () => {
    it("holds back a transition carrying the household guard while any of its blocks exists", async () => {
      const sam = await adult();
      const [leo, mia] = [await child(sam), await child(sam)];
      const miaRow = invited(mia);
      const gameId = await lobby([row(leo, { joinedVia: "creator" }), miaRow]);
      const accept = (guard: { blockerId: string; blockedId: string }[]) => ({
        game: { updatedAt: T0 + 1 },
        updatePlayers: [{ id: miaRow.id, set: { state: "joined" as const, joinedAt: T0 + 1 } }],
        requireNoBlocks: guard,
      });
      // Every directed pair between the two sides: each child with their adult.
      const guard = [
        { blockerId: leo, blockedId: mia },
        { blockerId: mia, blockedId: leo },
        { blockerId: sam, blockedId: mia },
        { blockerId: mia, blockedId: sam },
        { blockerId: sam, blockedId: leo },
        { blockerId: leo, blockedId: sam },
      ];
      await block(sam, leo);
      expect(await repos().games.applyTransition(gameId, 0, accept(guard))).toBe("stale");
      // Nothing of it is written: the row is still an invitation, the version unmoved.
      const loaded = await repos().games.load(gameId);
      expect(loaded?.game.version).toBe(0);
      expect(loaded?.players.find((p) => p.id === miaRow.id)?.state).toBe("invited");
      // A guard that names no existing block lets the same transition through.
      expect(await repos().games.applyTransition(gameId, 0, accept(guard.slice(0, 4)))).toBe("ok");
      expect((await repos().games.load(gameId))?.players[1]?.state).toBe("joined");
    });

    it("checks a guard of many pairs in one statement, within D1's bound parameters", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const gameId = await lobby([row(sam, { joinedVia: "creator" }), row(leo)]);
      // More pairs than D1's 100 bound parameters could carry one by one.
      const many = Array.from({ length: 120 }, () => ({
        blockerId: crypto.randomUUID(),
        blockedId: crypto.randomUUID(),
      }));
      expect(
        await repos().games.applyTransition(gameId, 0, {
          game: { updatedAt: T0 + 1 },
          requireNoBlocks: many,
        }),
      ).toBe("ok");
      await block(leo, sam);
      expect(
        await repos().games.applyTransition(gameId, 1, {
          game: { updatedAt: T0 + 2 },
          requireNoBlocks: [...many, { blockerId: leo, blockedId: sam }],
        }),
      ).toBe("stale");
    });

    it("writes no past opponents for a pair with a child, even when a transition asks (04 invariant 8)", async () => {
      const [sam, ada] = [await adult(), await adult()];
      const leo = await child(sam);
      const gameId = await lobby([]);
      const pairs = [
        [sam, leo],
        [leo, sam],
        [sam, ada],
        [ada, sam],
      ].map(([userId = "", otherId = ""]) => ({ userId, otherId, lastFinishedAt: T0 }));
      expect(
        await repos().games.applyTransition(gameId, 0, {
          game: { updatedAt: T0 },
          pastOpponents: pairs,
        }),
      ).toBe("ok");
      const rows = await sql(
        "SELECT user_id, other_id FROM past_opponents WHERE user_id IN (?, ?, ?) ORDER BY user_id",
        sam,
        leo,
        ada,
      );
      expect(rows).toEqual(
        [
          { user_id: sam, other_id: ada },
          { user_id: ada, other_id: sam },
        ].sort((x, y) => (x.user_id < y.user_id ? -1 : 1)),
      );
    });

    it("lets a child be blocked like any person with a joined row (06 §9.7 rule 7)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const other = await adult();
      await lobby([row(other, { joinedVia: "creator" }), row(leo)]);
      expect(await repos().users.canBlock(other, leo)).toBe(true);
    });

    it("lists the lobbies with a child that a block reaches through a household (06 §9.7 rule 5)", async () => {
      const sam = await adult();
      const [leo, mia] = [await child(sam), await child(sam)];
      const [ada, bo] = [await adult(), await adult()];
      const at = (n: number) => ({ createdAt: T0 + n });
      // Sam blocks Leo: a lobby of Leo's sibling Mia with Leo, where Sam has no row.
      const siblings = await lobby([row(mia, { joinedVia: "creator" }), invited(leo)], at(1));
      // Sam's own lobby with Leo.
      const own = await lobby([row(sam, { joinedVia: "creator" }), invited(leo)], at(2));
      // No child: left to the plain block rules (blockableLobbies).
      await lobby([row(sam, { joinedVia: "creator" }), row(ada)], at(3));
      // Ended, or a row out of the lobby: not listed.
      await lobby([row(sam, { joinedVia: "creator" }), row(leo)], {
        ...at(4),
        status: "cancelled",
      });
      await lobby(
        [row(sam, { joinedVia: "creator" }), row(leo, { state: "declined", joinedAt: null })],
        at(5),
      );
      // Too old, or of a version this build doesn't run.
      await lobby([row(sam, { joinedVia: "creator" }), row(leo)], { createdAt: T0 - 30 * DAY });
      await lobby([row(sam, { joinedVia: "creator" }), row(leo)], { ...at(6), gameVersion: 9 });
      // Nobody of either side.
      await lobby([row(ada, { joinedVia: "creator" }), row(bo)], at(7));
      const page = { createdAfter: T0 - DAY, installed: INSTALLED, limit: 10 };
      expect(await repos().games.householdLobbies(sam, leo, page)).toEqual([siblings, own]);
      // Either way round, and within the limit.
      expect(await repos().games.householdLobbies(leo, sam, { ...page, limit: 1 })).toEqual([
        siblings,
      ]);
      expect(await repos().games.householdLobbies(sam, leo, { ...page, installed: [] })).toEqual(
        [],
      );
    });

    it("gives a child's subscriptions only with the setting on and notifications on (06 §9.10)", async () => {
      const sam = await adult();
      const quiet = await child(sam);
      const allowed = await child(sam, { notifications: true });
      const subscribe = async (userId: string) => {
        const sessionId = crypto.randomUUID();
        await repos().sessions.create({
          id: sessionId,
          userId,
          tokenHash: crypto.randomUUID(),
          createdAt: T0,
          expiresAt: T0 + DAY,
          lastSeenAt: T0,
        });
        await repos().pushSubscriptions.save(
          {
            id: crypto.randomUUID(),
            userId,
            sessionId,
            endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
            p256dh: "p256dh",
            auth: "auth",
            createdAt: T0,
          },
          { maxPerUser: 10, live: LIVE },
        );
      };
      for (const id of [sam, quiet, allowed]) await subscribe(id);
      const owners = async (options?: { children?: boolean }) =>
        (await repos().pushSubscriptions.forUsers([sam, quiet, allowed], LIVE, options))
          .map((found) => found.userId)
          .sort();
      // The setting off: no child at all, whatever `notifications` says (06 §9.1).
      expect(await owners()).toEqual([sam]);
      expect(await owners({ children: false })).toEqual([sam]);
      expect(await owners({ children: true })).toEqual([sam, allowed].sort());
    });

    it("lists a child's finished game with the public summary, never a seat's (04 invariant 4)", async () => {
      const sam = await adult();
      const leo = await child(sam);
      const gameId = await lobby([row(sam, { seat: 0 }), row(leo, { seat: 1 })], {
        status: "finished",
        endedAt: T0 + 1,
        lastActionAt: T0 + 1,
        finalViews: JSON.stringify({
          public: { summary: { headline: "public" } },
          seats: [
            { view: {}, summary: { headline: "seat 0" } },
            { view: {}, summary: { headline: "seat 1" } },
          ],
        }),
      });
      const listed = async (publicSummary: boolean) =>
        (
          await repos().games.listForUser({
            userId: leo,
            finishedSince: T0 - DAY,
            endedSince: T0 - DAY,
            limit: 10,
            publicSummary,
          })
        ).find((found) => found.game.id === gameId)?.game.finalSummary;
      expect(JSON.parse((await listed(true)) ?? "null")).toEqual({ headline: "public" });
      expect(JSON.parse((await listed(false)) ?? "null")).toEqual({ headline: "seat 1" });
    });
  });
}
