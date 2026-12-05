/**
 * The shared repository contract suite (docs/spec/03-architecture.md §4): the same tests run
 * against every adapter — Node's `node:sqlite` in `apps/node`, D1 in `apps/worker` — so both
 * behave identically. Exported as `@your-move/server/testing`; never part of a runtime build.
 *
 * Each adapter provides one migrated database for the whole suite; tests isolate themselves with
 * fresh ids, so the suite also runs against a database that other tests have used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { address, authRepositoryContract } from "./auth-contract.js";
import { childRepositoryContract } from "./child-contract.js";
import { childGamesRepositoryContract } from "./child-games-contract.js";
import { feedbackRepositoryContract } from "./feedback-contract.js";
import { householdRepositoryContract } from "./household-contract.js";
import { inviteRepositoryContract } from "./invite-contract.js";
import { joinLinkRepositoryContract } from "./join-link-contract.js";
import { nudgeRepositoryContract } from "./nudge-contract.js";
import { pairingRepositoryContract } from "./pairing-contract.js";
import { pushRepositoryContract } from "./push-contract.js";
import type {
  GamePlayerRecord,
  GameWriteSet,
  NewGame,
  NewGamePlayer,
  NewUser,
  Repositories,
} from "./repositories.js";

export interface ContractTarget {
  readonly repos: Repositories;
  /**
   * Runs one SQL statement on the same database and returns its rows: for arranging and checking
   * rows that no repository writes yet (API tokens, blocks) in tests only.
   */
  sql(statement: string, ...params: (string | number | null)[]): Promise<Record<string, unknown>[]>;
  /** Releases the database after the suite. */
  close(): Promise<void>;
}

const T0 = Date.UTC(2026, 0, 1);

function newGame(overrides: Partial<NewGame> = {}): NewGame {
  return {
    id: crypto.randomUUID(),
    gameType: "contract",
    gameVersion: 1,
    options: "{}",
    status: "lobby",
    seats: 2,
    turnTimeoutDays: 3,
    seatOrder: "join",
    aiAssistance: "off",
    lastActionAt: T0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function player(overrides: Partial<NewGamePlayer> = {}): NewGamePlayer {
  return { id: crypto.randomUUID(), state: "joined", joinedAt: T0, ...overrides };
}

/** An active two-seat game, its two players seated, seat 0 to act. */
async function activeGame(repos: Repositories): Promise<{
  gameId: string;
  seat0: string;
  seat1: string;
}> {
  const game = newGame({ status: "active", state: '{"turn":0}', startedAt: T0 });
  const seat0 = player({ seat: 0, state: "playing", toAct: 1, toActSince: T0 });
  const seat1 = player({ seat: 1, state: "playing" });
  await repos.games.create(game, [seat0, seat1]);
  return { gameId: game.id, seat0: seat0.id, seat1: seat1.id };
}

/** Seat `seat` plays action number `seq`; the turn passes to the other seat. */
function move(ids: { seat0: string; seat1: string }, seq: number, seat: number, tag: string) {
  const [mover, next] = seat === 0 ? [ids.seat0, ids.seat1] : [ids.seat1, ids.seat0];
  return {
    game: {
      state: JSON.stringify({ turn: 1 - seat, tag }),
      actionCount: seq,
      lastActionAt: T0 + seq,
      updatedAt: T0 + seq,
    },
    updatePlayers: [
      { id: mover, set: { toAct: 0, toActSince: null, actedOnce: 1, score: seq } },
      { id: next, set: { toAct: 1, toActSince: T0 + seq } },
    ],
    insertActions: [
      {
        seq,
        seat,
        kind: "action",
        action: JSON.stringify({ tag }),
        record: JSON.stringify({ tag }),
        describe: JSON.stringify([tag]),
        createdAt: T0 + seq,
      },
    ],
  } satisfies GameWriteSet;
}

function bySeat(players: readonly GamePlayerRecord[]) {
  return players.map((row) => ({
    seat: row.seat,
    toAct: row.toAct,
    toActSince: row.toActSince,
    actedOnce: row.actedOnce,
    score: row.score,
  }));
}

export function repositoryContract(name: string, connect: () => Promise<ContractTarget>): void {
  describe(`repository contract: ${name}`, () => {
    let target: ContractTarget;
    let repos: Repositories;

    beforeAll(async () => {
      target = await connect();
      repos = target.repos;
    });

    afterAll(async () => {
      await target.close();
    });

    authRepositoryContract(() => target);
    nudgeRepositoryContract(() => target);
    pushRepositoryContract(() => target);
    inviteRepositoryContract(() => target);
    joinLinkRepositoryContract(() => target);
    feedbackRepositoryContract(() => target);
    childRepositoryContract(() => target);
    childGamesRepositoryContract(() => target);
    householdRepositoryContract(() => target);
    pairingRepositoryContract(() => target);

    describe("users", () => {
      it("creates and finds a user by id and by email", async () => {
        const id = crypto.randomUUID();
        const email = address(id);
        await repos.users.create({ id, email, createdAt: T0, updatedAt: T0 });
        const byId = await repos.users.findById(id);
        expect(byId).toMatchObject({
          id,
          email,
          kind: "human",
          settings: "{}",
          displayName: null,
          onboardedAt: null,
        });
        expect(await repos.users.findByEmail(email)).toEqual(byId);
        expect(await repos.users.findById(crypto.randomUUID())).toBeNull();
        expect(await repos.users.findByEmail(address(crypto.randomUUID()))).toBeNull();
      });

      it("refuses a second user with the same email", async () => {
        const email = address(crypto.randomUUID());
        await repos.users.create({ id: crypto.randomUUID(), email, createdAt: T0, updatedAt: T0 });
        await expect(
          repos.users.create({ id: crypto.randomUUID(), email, createdAt: T0, updatedAt: T0 }),
        ).rejects.toThrow();
      });

      it("allows any number of users without an email (AI accounts)", async () => {
        const owner = crypto.randomUUID();
        await repos.users.create({
          id: owner,
          email: address(owner),
          createdAt: T0,
          updatedAt: T0,
        });
        for (let i = 0; i < 2; i++) {
          await repos.users.create({
            id: crypto.randomUUID(),
            kind: "agent",
            ownerUserId: owner,
            createdAt: T0,
            updatedAt: T0,
          });
        }
      });

      it("remembers game options by changing only those keys (A2 review S-3)", async () => {
        const id = crypto.randomUUID();
        const settings = async () =>
          JSON.parse((await repos.users.findById(id))?.settings ?? "null") as unknown;
        await repos.users.create({
          id,
          email: address(id),
          settings: JSON.stringify({ whoCanAddMe: "nobody", lastOptions: { example: { x: 2 } } }),
          createdAt: T0,
          updatedAt: T0,
        });
        await repos.users.rememberGameOptions(id, {
          gameType: "words",
          input: JSON.stringify({ ruleset: "casual", n: [1, "two"] }),
          updatedAt: T0 + 1,
        });
        expect(await settings()).toEqual({
          whoCanAddMe: "nobody",
          lastOptions: { example: { x: 2 }, words: { ruleset: "casual", n: [1, "two"] } },
          lastGameType: "words",
        });
        expect((await repos.users.findById(id))?.updatedAt).toBe(T0 + 1);
        await repos.users.rememberGameOptions(id, {
          gameType: "example",
          input: null,
          updatedAt: T0 + 2,
        });
        expect(await settings()).toMatchObject({
          lastOptions: { example: { x: 2 } },
          lastGameType: "example",
        });
        // Settings that aren't an object, or a lastOptions that isn't one, count as empty.
        for (const stored of ["{", "[1]", JSON.stringify({ lastOptions: 5, keep: true })]) {
          const other = crypto.randomUUID();
          await repos.users.create({
            id: other,
            email: address(other),
            settings: stored,
            createdAt: T0,
            updatedAt: T0,
          });
          await repos.users.rememberGameOptions(other, {
            gameType: "words",
            input: "{}",
            updatedAt: T0,
          });
          expect(JSON.parse((await repos.users.findById(other))?.settings ?? "")).toEqual({
            ...(stored.includes("keep") ? { keep: true } : {}),
            lastOptions: { words: {} },
            lastGameType: "words",
          });
        }
      });
    });

    describe("games", () => {
      it("creates a game with its players, at version 0 with no write token", async () => {
        const game = newGame();
        const creator = player({ joinedVia: "creator" });
        const invited = player({ state: "invited", inviteEmail: "friend@example.org" });
        await repos.games.create(game, [creator, invited]);

        expect(await repos.games.get(game.id)).toMatchObject({
          ...game,
          version: 0,
          writeToken: null,
          actionCount: 0,
          state: null,
          finalViews: null,
        });
        const rows = await repos.games.players(game.id);
        expect(rows).toHaveLength(2);
        expect(rows.find((row) => row.id === invited.id)).toMatchObject({
          gameId: game.id,
          seat: null,
          state: "invited",
          delivery: "normal",
          toAct: 0,
          actedOnce: 0,
          lastSeenVersion: 0,
          timeoutRemindersSent: 0,
        });
        expect(await repos.games.get(crypto.randomUUID())).toBeNull();
      });

      it("creates nothing when one row of the game is refused", async () => {
        const game = newGame();
        const user = crypto.randomUUID();
        await repos.users.create({
          id: user,
          email: address(user),
          createdAt: T0,
          updatedAt: T0,
        });
        // The same user twice in one game breaks the unique (game_id, user_id) index.
        await expect(
          repos.games.create(game, [player({ userId: user }), player({ userId: user })]),
        ).rejects.toThrow();
        expect(await repos.games.get(game.id)).toBeNull();
        expect(await repos.games.players(game.id)).toEqual([]);
      });

      it("enforces foreign keys", async () => {
        const game = newGame({ createdBy: crypto.randomUUID() });
        await expect(repos.games.create(game, [])).rejects.toThrow();
        expect(await repos.games.get(game.id)).toBeNull();
      });

      it("allows many seatless rows but only one row per seat", async () => {
        await repos.games.create(newGame(), [player(), player(), player()]);
        const game = newGame({ status: "active" });
        await expect(
          repos.games.create(game, [player({ seat: 0 }), player({ seat: 0 })]),
        ).rejects.toThrow();
      });

      it("lists live games: lobby and active only", async () => {
        const type = `t${crypto.randomUUID().slice(0, 8)}`;
        const created = await Promise.all(
          (["lobby", "active", "finished", "cancelled", "expired", "declined"] as const).map(
            async (status, index) => {
              const game = newGame({ gameType: type, gameVersion: index + 1, status });
              await repos.games.create(game, []);
              return game;
            },
          ),
        );
        const live = (await repos.games.liveGames()).filter((game) => game.gameType === type);
        expect(live.sort((a, b) => a.gameVersion - b.gameVersion)).toEqual([
          { id: created[0]?.id, gameType: type, gameVersion: 1 },
          { id: created[1]?.id, gameType: type, gameVersion: 2 },
        ]);
      });
    });

    describe("games: reads for the framework (A2)", () => {
      const human = async () => {
        const id = crypto.randomUUID();
        await repos.users.create({ id, email: address(id), createdAt: T0, updatedAt: T0 });
        return id;
      };

      it("tells which candidates are a user's past opponents", async () => {
        const user = await human();
        const [past, other, onlyTheirs] = [await human(), await human(), await human()];
        await target.sql(
          "INSERT INTO past_opponents (user_id, other_id, last_finished_at) VALUES (?, ?, ?), (?, ?, ?)",
          user,
          past,
          T0,
          onlyTheirs,
          user,
          T0,
        );
        expect(await repos.users.pastOpponentsOf(user, [past, other, onlyTheirs, ""])).toEqual([
          past,
        ]);
        expect(await repos.users.pastOpponentsOf(user, [])).toEqual([]);
      });

      /** An onboarded human with a display name, as a past opponent who can be picked must be. */
      const pickable = async (
        name = "Pat",
        extra: Partial<Pick<NewUser, "suspendedAt" | "deletionRequestedAt">> = {},
      ) => {
        const id = crypto.randomUUID();
        await repos.users.create({
          id,
          email: address(id),
          displayName: name,
          onboardedAt: T0,
          createdAt: T0,
          updatedAt: T0,
          ...extra,
        });
        return id;
      };
      const pair = async (a: string, b: string, at: number) =>
        target.sql(
          "INSERT INTO past_opponents (user_id, other_id, last_finished_at) VALUES (?, ?, ?), (?, ?, ?)",
          a,
          b,
          at,
          b,
          a,
          at,
        );
      const block = async (blocker: string, blocked: string) =>
        target.sql(
          "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
          blocker,
          blocked,
          T0,
        );

      it("tells which candidates can be picked: onboarded human past opponents with no block (A12)", async () => {
        const user = await pickable("Me");
        const ok = await pickable("Ok");
        const notOnboarded = await human();
        const blockedByMe = await pickable("Blocked");
        const blockingMe = await pickable("Blocking");
        const suspended = await pickable("Gone", { suspendedAt: T0 });
        const leaving = await pickable("Leaving", { deletionRequestedAt: T0 });
        const stranger = await pickable("Stranger");
        for (const other of [ok, notOnboarded, blockedByMe, blockingMe, suspended, leaving]) {
          await pair(user, other, T0);
        }
        await block(user, blockedByMe);
        await block(blockingMe, user);
        const candidates = [
          ok,
          notOnboarded,
          blockedByMe,
          blockingMe,
          suspended,
          leaving,
          stranger,
          "",
        ];
        expect(await repos.users.pickableOpponents(user, candidates)).toEqual([ok]);
        expect(await repos.users.pickableOpponents(user, [])).toEqual([]);
        // Only the user's own pairs: the other side's view is its own.
        expect(await repos.users.pickableOpponents(stranger, [user, ok])).toEqual([]);
      });

      it("lists a user's recent opponents newest first, at most the limit, never another user's pairs (A12)", async () => {
        const user = await pickable("Me");
        const [old, recent, newest] = [
          await pickable("Old"),
          await pickable("Recent"),
          await pickable("Newest"),
        ];
        const blocked = await pickable("Blocked");
        const theirs = await pickable("Theirs");
        const theirOpponent = await pickable("Their opponent");
        await pair(user, old, T0 + 1);
        await pair(user, recent, T0 + 2);
        await pair(user, newest, T0 + 3);
        await pair(user, blocked, T0 + 4);
        await pair(theirs, theirOpponent, T0 + 5);
        await block(blocked, user);
        expect(await repos.users.recentOpponents(user, 50)).toEqual([
          { userId: newest, displayName: "Newest", lastPlayedAt: T0 + 3 },
          { userId: recent, displayName: "Recent", lastPlayedAt: T0 + 2 },
          { userId: old, displayName: "Old", lastPlayedAt: T0 + 1 },
        ]);
        expect((await repos.users.recentOpponents(user, 2)).map((row) => row.userId)).toEqual([
          newest,
          recent,
        ]);
        expect((await repos.users.recentOpponents(theirs, 50)).map((row) => row.userId)).toEqual([
          theirOpponent,
        ]);
        expect(await repos.users.recentOpponents(await pickable(), 50)).toEqual([]);
      });

      describe("adding a link joiner to a creator's players (05 `add-player`, alpha A19)", () => {
        const pairsOf = (a: string, b: string) =>
          target.sql(
            "SELECT user_id, other_id, last_finished_at FROM past_opponents WHERE (user_id = ? AND other_id = ?) OR (user_id = ? AND other_id = ?) ORDER BY user_id = ? DESC",
            a,
            b,
            b,
            a,
            a,
          );

        it("writes the pair both ways at the given time, and a repeat changes nothing", async () => {
          const [a, b] = [await pickable("Ann"), await pickable("Bob")];
          await repos.users.addPastOpponents(a, b, T0 + 7);
          const written = [
            { user_id: a, other_id: b, last_finished_at: T0 + 7 },
            { user_id: b, other_id: a, last_finished_at: T0 + 7 },
          ];
          expect(await pairsOf(a, b)).toEqual(written);
          await repos.users.addPastOpponents(a, b, T0 + 7);
          expect(await pairsOf(a, b)).toEqual(written);
          // It is a pair like any other: each can now pick the other.
          expect(await repos.users.pickableOpponents(a, [b])).toEqual([b]);
          expect(await repos.users.pickableOpponents(b, [a])).toEqual([a]);
        });

        it("keeps the later time of a pair that already exists", async () => {
          const [a, b, c] = [await pickable("Ann"), await pickable("Bob"), await pickable("Cy")];
          await pair(a, b, T0 + 9);
          await repos.users.addPastOpponents(a, b, T0 + 5);
          expect((await pairsOf(a, b)).map((row) => row["last_finished_at"])).toEqual([
            T0 + 9,
            T0 + 9,
          ]);
          await pair(a, c, T0 + 1);
          await repos.users.addPastOpponents(c, a, T0 + 5);
          expect((await pairsOf(a, c)).map((row) => row["last_finished_at"])).toEqual([
            T0 + 5,
            T0 + 5,
          ]);
        });

        it("writes nothing across a block in either direction (04 invariant 6)", async () => {
          const [a, b, c] = [await pickable("Ann"), await pickable("Bob"), await pickable("Cy")];
          await block(a, b);
          await block(c, a);
          await repos.users.addPastOpponents(a, b, T0);
          await repos.users.addPastOpponents(a, c, T0);
          expect(await pairsOf(a, b)).toEqual([]);
          expect(await pairsOf(a, c)).toEqual([]);
        });

        it("writes nothing for an account that is gone, suspended, being deleted or an agent", async () => {
          const a = await pickable("Ann");
          const leaving = await pickable("Leaving", { deletionRequestedAt: T0 });
          const suspended = await pickable("Suspended", { suspendedAt: T0 });
          const agent = crypto.randomUUID();
          await repos.users.create({
            id: agent,
            kind: "agent",
            ownerUserId: a,
            displayName: "Helper",
            createdAt: T0,
            updatedAt: T0,
          });
          for (const other of [leaving, suspended, agent, crypto.randomUUID()]) {
            await repos.users.addPastOpponents(a, other, T0);
            await repos.users.addPastOpponents(other, a, T0);
          }
          expect(
            await target.sql(
              "SELECT user_id FROM past_opponents WHERE user_id = ? OR other_id = ?",
              a,
              a,
            ),
          ).toEqual([]);
        });
      });

      it("finds the blocks among a set of users, in either direction (A12)", async () => {
        const [a, b, c, d] = [await human(), await human(), await human(), await human()];
        await block(a, b);
        await block(c, a);
        await block(d, a);
        expect(
          (await repos.users.blocksAmong([a, b, c, ""])).sort((x, y) =>
            x.blockerId < y.blockerId ? -1 : 1,
          ),
        ).toEqual(
          [
            { blockerId: a, blockedId: b },
            { blockerId: c, blockedId: a },
          ].sort((x, y) => (x.blockerId < y.blockerId ? -1 : 1)),
        );
        expect(await repos.users.blocksAmong([b, c])).toEqual([]);
        expect(await repos.users.blocksAmong([])).toEqual([]);
      });

      describe("blocks made by their users (05 §Blocks, alpha A23)", () => {
        const pair = (a: string, b: string) =>
          target.sql(
            "INSERT INTO past_opponents (user_id, other_id, last_finished_at) VALUES (?, ?, ?), (?, ?, ?)",
            a,
            b,
            T0,
            b,
            a,
            T0,
          );
        const pairsOf = (id: string) =>
          target.sql(
            "SELECT user_id, other_id FROM past_opponents WHERE user_id = ? OR other_id = ?",
            id,
            id,
          );

        it("may block a past opponent, someone already blocked, or an attributable co-player", async () => {
          const [a, past, shared, stranger, blocked] = [
            await human(),
            await human(),
            await human(),
            await human(),
            await human(),
          ];
          await pair(a, past);
          // A finished game in which `shared` joined: their row has been joined, so it counts in
          // either direction, the creator's included.
          const game = newGame({ status: "finished", createdBy: a });
          await repos.games.create(game, [
            player({ userId: a, joinedVia: "creator", seat: 0, state: "out" }),
            player({ userId: shared, seat: 1, state: "out" }),
          ]);
          await block(a, blocked);
          const agent = crypto.randomUUID();
          await repos.users.create({
            id: agent,
            kind: "agent",
            ownerUserId: past,
            createdAt: T0,
            updatedAt: T0,
          });
          await pair(a, agent);
          expect(await repos.users.canBlock(a, past)).toBe(true);
          expect(await repos.users.canBlock(a, shared)).toBe(true);
          expect(await repos.users.canBlock(shared, a)).toBe(true);
          expect(await repos.users.canBlock(a, blocked)).toBe(true);
          expect(await repos.users.canBlock(a, stranger)).toBe(false);
          expect(await repos.users.canBlock(a, a)).toBe(false);
          expect(await repos.users.canBlock(a, agent)).toBe(false);
          expect(await repos.users.canBlock(a, crypto.randomUUID())).toBe(false);
        });

        it("never counts a row never joined, whatever the viewer's own row (A23-S-1, S2-1, S2-2)", async () => {
          const [creator, typed, declined, picked, someone] = [
            await human(),
            await human(),
            await human(),
            await human(),
            await human(),
          ];
          const lobby = newGame({ status: "lobby", createdBy: creator, seats: 5 });
          await repos.games.create(lobby, [
            player({ userId: creator, joinedVia: "creator" }),
            // A typed address resolved to a user, open or declined: never the creator's to block.
            player({
              userId: typed,
              state: "invited",
              joinedAt: null,
              inviteEmail: address(typed),
            }),
            player({ userId: declined, state: "declined", joinedAt: null }),
            // An open row with no typed address, as a pick, or a typed row an ended lobby
            // cleared, looks: never counts either. A real pick is a past opponent anyway.
            player({ userId: picked, state: "invited", joinedAt: null }),
          ]);
          expect(await repos.users.canBlock(creator, typed)).toBe(false);
          expect(await repos.users.canBlock(creator, declined)).toBe(false);
          expect(await repos.users.canBlock(creator, picked)).toBe(false);
          await pair(creator, picked);
          expect(await repos.users.canBlock(creator, picked)).toBe(true);
          // Each invitee sees the creator, who has joined.
          expect(await repos.users.canBlock(typed, creator)).toBe(true);
          // An inert invitation's holder answers as anyone else in a game with the creator: the
          // answer must not tell them their invitation went inert (A23-S2-1).
          const inertHolder = await human();
          const other = newGame({ status: "lobby", createdBy: someone });
          await repos.games.create(other, [
            player({ userId: someone, joinedVia: "creator" }),
            player({ userId: inertHolder, state: "invited", joinedAt: null, delivery: "inert" }),
          ]);
          expect(await repos.users.canBlock(inertHolder, someone)).toBe(true);
        });

        it("holds a transition back while a block lies between its actor and a joined member (A23-S-4)", async () => {
          const [host, joiner, guest] = [await human(), await human(), await human()];
          const game = newGame({ status: "lobby", createdBy: host, seats: 3 });
          const guestRow = player({ userId: guest, state: "invited", joinedAt: null });
          await repos.games.create(game, [
            player({ userId: host, joinedVia: "creator" }),
            player({ userId: joiner, joinedVia: "invitation" }),
            guestRow,
          ]);
          await block(joiner, guest);
          const accept = {
            game: { updatedAt: T0 + 1 },
            updatePlayers: [{ id: guestRow.id, set: { state: "joined" as const, joinedAt: T0 } }],
            requireUnblocked: { userId: guest },
          };
          expect(await repos.games.applyTransition(game.id, 0, accept)).toBe("stale");
          expect((await repos.games.load(game.id))?.players[2]?.state).toBe("invited");
          // An accept with `inertBlockedBy` flips, in its own winning batch, the open invitations
          // of those its actor blocked in this game, and nothing else (A23-S3-1).
          const flips = newGame({ status: "lobby", createdBy: host, seats: 4 });
          const actorRow = player({ userId: guest, state: "invited", joinedAt: null });
          const blockedRow = player({ userId: joiner, state: "invited", joinedAt: null });
          const otherRow = player({ userId: await human(), state: "invited", joinedAt: null });
          await repos.games.create(flips, [
            player({ userId: host, joinedVia: "creator" }),
            actorRow,
            blockedRow,
            otherRow,
          ]);
          await block(guest, joiner);
          expect(
            await repos.games.applyTransition(flips.id, 0, {
              game: { updatedAt: T0 + 3 },
              updatePlayers: [{ id: actorRow.id, set: { state: "joined" as const, joinedAt: T0 } }],
              inertBlockedBy: { userId: guest },
            }),
          ).toBe("ok");
          const deliveries = (await repos.games.load(flips.id))?.players.map((row) => row.delivery);
          expect(deliveries).toEqual(["normal", "normal", "inert", "normal"]);
          // A losing transition flips nothing.
          await block(host, otherRow.userId ?? "");
          expect(
            await repos.games.applyTransition(flips.id, 0, {
              game: { updatedAt: T0 + 4 },
              inertBlockedBy: { userId: host },
            }),
          ).toBe("stale");
          expect((await repos.games.load(flips.id))?.players[3]?.delivery).toBe("normal");
          // The host has no block with anyone joined: their transition goes through.
          expect(
            await repos.games.applyTransition(game.id, 0, {
              game: { updatedAt: T0 + 2 },
              requireUnblocked: { userId: host },
            }),
          ).toBe("ok");
        });

        it("makes the person blocked's open invitations inert where the blocker has joined, and no version moves", async () => {
          const [blocker, other, host] = [await human(), await human(), await human()];
          const shared = newGame({ status: "lobby", createdBy: host, seats: 4 });
          await repos.games.create(shared, [
            player({ userId: host, joinedVia: "creator" }),
            player({ userId: blocker, joinedVia: "invitation" }),
            player({ userId: other, state: "invited", joinedAt: null }),
          ]);
          // Where the blocker is only invited, their own accept keeps the pair apart (P2-2).
          const invitedOnly = newGame({ status: "lobby", createdBy: host, seats: 3 });
          await repos.games.create(invitedOnly, [
            player({ userId: host, joinedVia: "creator" }),
            player({ userId: blocker, state: "invited", joinedAt: null, delivery: "hidden" }),
            player({ userId: other, state: "invited", joinedAt: null }),
          ]);
          // A lobby the blocker isn't in, and one where their own row is inert: untouched.
          const apart = newGame({ status: "lobby", createdBy: host });
          await repos.games.create(apart, [
            player({ userId: host, joinedVia: "creator" }),
            player({ userId: other, state: "invited", joinedAt: null }),
          ]);
          const unseen = newGame({ status: "lobby", createdBy: host, seats: 3 });
          await repos.games.create(unseen, [
            player({ userId: host, joinedVia: "creator" }),
            player({ userId: blocker, state: "invited", joinedAt: null, delivery: "inert" }),
            player({ userId: other, state: "invited", joinedAt: null, delivery: "hidden" }),
          ]);
          await repos.users.block(blocker, other, T0);
          const delivery = async (gameId: string) =>
            (
              await target.sql(
                "SELECT delivery FROM game_players WHERE game_id = ? AND user_id = ?",
                gameId,
                other,
              )
            )[0]?.["delivery"];
          expect(await delivery(shared.id)).toBe("inert");
          expect(await delivery(invitedOnly.id)).toBe("normal");
          expect(await delivery(apart.id)).toBe("normal");
          expect(await delivery(unseen.id)).toBe("hidden");
          expect((await repos.games.get(shared.id))?.version).toBe(0);
        });

        it("writes a block with its pair's past opponents deleted both ways, once", async () => {
          const [a, b, c] = [await human(), await human(), await human()];
          await pair(a, b);
          await pair(a, c);
          await repos.users.block(b, a, T0 + 5);
          await repos.users.block(b, a, T0 + 9);
          expect(await repos.users.blocksOf(b, { limit: 10 })).toEqual([
            { userId: a, displayName: null, createdAt: T0 + 5 },
          ]);
          expect((await pairsOf(b)).length).toBe(0);
          expect((await pairsOf(c)).length).toBe(2);
          expect(await repos.users.unblock(a, b)).toBe(false);
          expect(await repos.users.unblock(b, a)).toBe(true);
          expect(await repos.users.unblock(b, a)).toBe(false);
          expect(await repos.users.blocksOf(b, { limit: 10 })).toEqual([]);
          // Unblocking brings no pair back.
          expect((await pairsOf(b)).length).toBe(0);
        });

        it("lists a user's blocks newest first, then by id, from a cursor", async () => {
          const a = await human();
          const others = [await human(), await human(), await human()];
          await repos.users.block(a, others[0] ?? "", T0 + 1);
          await repos.users.block(a, others[1] ?? "", T0 + 2);
          await repos.users.block(a, others[2] ?? "", T0 + 2);
          await repos.users.update(others[0] ?? "", { displayName: "Zed", updatedAt: T0 });
          const all = await repos.users.blocksOf(a, { limit: 10 });
          const tied = [others[1] ?? "", others[2] ?? ""].sort().reverse();
          expect(all.map((row) => row.userId)).toEqual([...tied, others[0]]);
          expect(all[2]?.displayName).toBe("Zed");
          const last = all[0];
          if (last === undefined) throw new Error("no rows");
          expect(
            (
              await repos.users.blocksOf(a, {
                after: { createdAt: last.createdAt, userId: last.userId },
                limit: 1,
              })
            ).map((row) => row.userId),
          ).toEqual([tied[1]]);
        });

        it("lists the lobbies a block changes: only rows the viewer can tell are theirs", async () => {
          const [viewer, other, third] = [await human(), await human(), await human()];
          const lobby = async (
            rows: readonly NewGamePlayer[],
            overrides: Partial<NewGame> = {},
          ): Promise<string> => {
            const game = newGame({ seats: 4, ...overrides });
            await repos.games.create(game, [...rows]);
            return game.id;
          };
          const at = (n: number) => ({ createdAt: T0 + n });
          // The other has joined the viewer's lobby: listed.
          const joined = await lobby(
            [
              player({ userId: viewer, joinedVia: "creator" }),
              player({ userId: other, joinedVia: "invitation" }),
            ],
            at(1),
          );
          // The viewer's own pick: listed.
          const picked = await lobby(
            [
              player({ userId: viewer, joinedVia: "creator" }),
              player({ userId: other, state: "invited", joinedAt: null }),
            ],
            at(2),
          );
          // The viewer typed the other's address: never listed (Q3).
          await lobby(
            [
              player({ userId: viewer, joinedVia: "creator" }),
              player({
                userId: other,
                state: "invited",
                joinedAt: null,
                inviteEmail: address(other),
              }),
            ],
            at(3),
          );
          // The other's invitation in someone else's lobby: never listed.
          await lobby(
            [
              player({ userId: third, joinedVia: "creator" }),
              player({ userId: viewer, joinedVia: "invitation" }),
              player({ userId: other, state: "invited", joinedAt: null }),
            ],
            at(4),
          );
          // The other created it and the viewer holds an invitation: listed.
          const theirs = await lobby(
            [
              player({ userId: other, joinedVia: "creator" }),
              player({ userId: viewer, state: "invited", joinedAt: null }),
            ],
            at(5),
          );
          // The viewer's row is inert: never listed (no membership).
          await lobby(
            [
              player({ userId: other, joinedVia: "creator" }),
              player({ userId: viewer, state: "invited", joinedAt: null, delivery: "inert" }),
            ],
            at(6),
          );
          // The other declined: nothing to change.
          await lobby(
            [
              player({ userId: viewer, joinedVia: "creator" }),
              player({ userId: other, state: "declined", joinedAt: null }),
            ],
            at(7),
          );
          // Started, or too old: never listed.
          await lobby(
            [
              player({ userId: viewer, joinedVia: "creator", seat: 0, state: "playing" }),
              player({ userId: other, seat: 1, state: "playing" }),
            ],
            { ...at(8), status: "active" },
          );
          await lobby(
            [
              player({ userId: viewer, joinedVia: "creator" }),
              player({ userId: other, joinedVia: "invitation" }),
            ],
            { createdAt: T0 - 10 },
          );
          // A third party's lobby both have joined: listed. The viewer's hidden invitation is a
          // member row: listed. A game type this build doesn't run: never listed.
          const thirds = await lobby(
            [
              player({ userId: third, joinedVia: "creator" }),
              player({ userId: viewer, joinedVia: "invitation" }),
              player({ userId: other, joinedVia: "invitation" }),
            ],
            at(9),
          );
          const hidden = await lobby(
            [
              player({ userId: other, joinedVia: "creator" }),
              player({ userId: viewer, state: "invited", joinedAt: null, delivery: "hidden" }),
            ],
            at(10),
          );
          await lobby(
            [
              player({ userId: viewer, joinedVia: "creator" }),
              player({ userId: other, joinedVia: "invitation" }),
            ],
            { ...at(11), gameType: "uninstalled" },
          );
          const installed = [{ gameType: "contract", gameVersion: 1 }];
          const window = (limit: number) => ({ createdAfter: T0 - 1, installed, limit });
          expect(await repos.games.blockableLobbies(viewer, other, window(10))).toEqual([
            joined,
            picked,
            theirs,
            thirds,
            hidden,
          ]);
          expect(await repos.games.blockableLobbies(viewer, other, window(2))).toEqual([
            joined,
            picked,
          ]);
          expect(
            await repos.games.blockableLobbies(viewer, other, { ...window(10), installed: [] }),
          ).toEqual([]);
        });
      });

      it("finds a user's overdue lobbies, oldest first (lazy expiry)", async () => {
        const user = await human();
        const other = await human();
        const make = async (
          createdAt: number,
          status: NewGame["status"],
          rows: NewGamePlayer[],
        ) => {
          const game = newGame({ createdAt, status, createdBy: other });
          await repos.games.create(game, rows);
          return game.id;
        };
        const older = await make(T0 - 2, "lobby", [
          player({ userId: user, state: "invited", joinedAt: null }),
        ]);
        const old = await make(T0 - 1, "lobby", [player({ userId: user })]);
        // Rows giving no access are not the user's lobbies: they never expire for them (A2-R3-1).
        await make(T0 - 1, "lobby", [player({ userId: user, state: "declined" })]);
        await make(T0 - 1, "lobby", [player({ userId: user, state: "left" })]);
        await make(T0 - 1, "lobby", [player({ userId: user, state: "removed" })]);
        await make(T0 - 1, "lobby", [
          player({ userId: user, state: "invited", delivery: "inert", joinedAt: null }),
        ]);
        await make(T0 + 1, "lobby", [player({ userId: user })]); // not overdue yet
        await make(T0 - 3, "cancelled", [player({ userId: user })]); // not a lobby
        await make(T0 - 4, "lobby", [player({ userId: other })]); // not the user's
        expect(await repos.games.overdueLobbies(user, T0, 10)).toEqual([older, old]);
        expect(await repos.games.overdueLobbies(user, T0, 1)).toEqual([older]);
      });

      it("lists the games account deletion takes a user out of, installed only, oldest first (alpha A33)", async () => {
        const user = await human();
        const other = await human();
        const make = async (
          createdAt: number,
          status: NewGame["status"],
          row: Partial<NewGamePlayer>,
          gameVersion = 1,
        ) => {
          const game = newGame({ createdAt, status, gameVersion });
          await repos.games.create(game, [player({ userId: user, ...row })]);
          return game.id;
        };
        const created = await make(T0 - 6, "lobby", { joinedVia: "creator" });
        const invited = await make(T0 - 5, "lobby", { state: "invited", joinedAt: null });
        // Whatever its delivery: an inert invitation still names the user (04 step 2).
        const inert = await make(T0 - 4, "lobby", {
          state: "invited",
          delivery: "inert",
          joinedAt: null,
        });
        const playing = await make(T0 - 3, "active", { state: "playing", seat: 0 });
        // Nothing to take them out of: a seat already out, a declined row, an ended game.
        await make(T0 - 2, "active", { state: "out", seat: 0 });
        await make(T0 - 2, "lobby", { state: "declined" });
        await make(T0 - 2, "finished", { state: "out", seat: 0 });
        await make(T0 - 2, "cancelled", {});
        // An orphaned game (a rules version this build doesn't run) is the orphan sweep's.
        await make(T0 - 2, "active", { state: "playing", seat: 0 }, 99);
        await repos.games.create(newGame(), [player({ userId: other })]);
        const installed = [{ gameType: "contract", gameVersion: 1 }];
        expect(await repos.games.departures(user, installed, 10)).toEqual([
          created,
          invited,
          inert,
          playing,
        ]);
        expect(await repos.games.departures(user, installed, 2)).toEqual([created, invited]);
        expect(await repos.games.departures(user, [], 10)).toEqual([]);
      });

      it("creates resources and invites with the game, and reads the game with its players at once", async () => {
        const creator = await human();
        const game = newGame({ createdBy: creator });
        const rows = [
          player({ userId: creator, joinedVia: "creator" }),
          player({ state: "invited", inviteEmail: "z@example.org", joinedAt: null }),
          player({ state: "invited", inviteEmail: "a@example.org", joinedAt: null }),
        ];
        await repos.games.create(game, rows, {
          resources: [{ kind: "dictionary", resourceId: "enable", version: 2 }],
          invites: [
            { id: crypto.randomUUID(), inviterId: creator, emailHash: "h1", expiresAt: T0 + 1 },
          ],
        });
        const loaded = await repos.games.load(game.id);
        expect(loaded?.game.id).toBe(game.id);
        // In the order the rows were added: the creator, then the invitees as typed.
        expect(loaded?.players.map((row) => row.id)).toEqual(rows.map((row) => row.id));
        expect(await repos.games.resources(game.id)).toEqual([
          { kind: "dictionary", resourceId: "enable", version: 2 },
        ]);
        expect(await repos.games.load(crypto.randomUUID())).toBeNull();
        expect(await repos.users.findByIds([creator, crypto.randomUUID()])).toEqual([
          expect.objectContaining({ id: creator }),
        ]);
        expect(await repos.users.findByIds([])).toEqual([]);
      });

      it("creates nothing when an invite of the game is refused", async () => {
        const game = newGame();
        await expect(
          repos.games.create(game, [player()], {
            invites: [
              {
                id: crypto.randomUUID(),
                inviterId: crypto.randomUUID(),
                emailHash: "h",
                expiresAt: T0,
              },
            ],
          }),
        ).rejects.toThrow();
        expect(await repos.games.get(game.id)).toBeNull();
      });

      it("reads history without the secret columns, and each game's newest action", async () => {
        const ids = await activeGame(repos);
        for (let seq = 1; seq <= 3; seq++) {
          await repos.games.applyTransition(
            ids.gameId,
            seq - 1,
            move(ids, seq, (seq - 1) % 2, `m${String(seq)}`),
          );
        }
        const history = await repos.games.history(ids.gameId, 1, 10);
        expect(history.map((row) => row.seq)).toEqual([2, 3]);
        for (const row of history) {
          expect(Object.keys(row).sort()).toEqual(
            ["createdAt", "describe", "gameId", "kind", "record", "seat", "seq", "via"].sort(),
          );
        }
        expect((await repos.games.history(ids.gameId, 0, 1)).map((row) => row.seq)).toEqual([1]);
        const other = await activeGame(repos);
        const last = await repos.games.lastActions([ids.gameId, other.gameId]);
        expect(last.map((row) => [row.gameId, row.seq])).toEqual([[ids.gameId, 3]]);
        expect(await repos.games.lastActions([])).toEqual([]);
      });

      it("lists a user's games newest first, by membership, retention and filters, with a cursor", async () => {
        const user = await human();
        const make = async (overrides: Partial<NewGame>, row: Partial<NewGamePlayer>) => {
          const game = newGame({ gameType: "listed", ...overrides });
          await repos.games.create(game, [player({ userId: user, ...row })]);
          return game.id;
        };
        const lobby = await make({ lastActionAt: T0 + 5 }, {});
        const invited = await make({ lastActionAt: T0 + 4 }, { state: "invited", joinedAt: null });
        const hidden = await make(
          { lastActionAt: T0 + 3 },
          { state: "invited", delivery: "hidden", joinedAt: null },
        );
        await make(
          { lastActionAt: T0 + 2 },
          { state: "invited", delivery: "inert", joinedAt: null },
        );
        await make({ lastActionAt: T0 + 1 }, { state: "declined" });
        const finishedOld = await make(
          { status: "finished", lastActionAt: T0, endedAt: T0 },
          { state: "out" },
        );
        const query = { userId: user, finishedSince: T0 + 1, endedSince: T0 + 1, limit: 10 };
        const listed = async (q: Partial<Parameters<typeof repos.games.listForUser>[0]> = {}) =>
          (await repos.games.listForUser({ ...query, ...q })).map((row) => row.game.id);
        expect(await listed()).toEqual([lobby, invited]);
        expect(await listed({ invitations: "normal" })).toEqual([invited]);
        expect(await listed({ invitations: "hidden" })).toEqual([hidden]);
        expect(await listed({ finishedSince: T0 })).toEqual([lobby, invited, finishedOld]);
        expect(await listed({ status: "finished", finishedSince: T0 })).toEqual([finishedOld]);
        expect(await listed({ gameType: "other" })).toEqual([]);
        expect(await listed({ limit: 1 })).toEqual([lobby]);
        expect(await listed({ after: { lastActionAt: T0 + 5, id: lobby } })).toEqual([invited]);
        const [row] = await repos.games.listForUser({ ...query, limit: 1 });
        expect(row?.member.userId).toBe(user);
        expect((await repos.games.playersOf([lobby, invited])).map((p) => p.gameId)).toEqual(
          [lobby, invited].sort(),
        );
        expect(await repos.games.playersOf([])).toEqual([]);
      });

      it("lists only the columns the list shows: the state while active, the own final summary", async () => {
        const user = await human();
        const at = T0 + 100;
        const active = newGame({
          status: "active",
          state: '{"secret":1}',
          setupRng: "[[2,1]]",
          lastActionAt: at + 1,
        });
        await repos.games.create(active, [player({ userId: user, seat: 1, state: "playing" })]);
        const finalViews = {
          seats: [
            { view: { hand: [7] }, summary: { headline: ["Seat 0's line"] } },
            { view: { hand: [9] }, summary: { headline: ["Your line"], scores: [1, 2] } },
          ],
          public: { view: null, summary: { headline: ["Public"] } },
        };
        const finished = newGame({
          status: "finished",
          state: '{"secret":2}',
          finalViews: JSON.stringify(finalViews),
          endedAt: at,
          lastActionAt: at,
        });
        await repos.games.create(finished, [player({ userId: user, seat: 1, state: "out" })]);
        const rows = await repos.games.listForUser({
          userId: user,
          finishedSince: T0,
          endedSince: T0,
          limit: 10,
        });
        expect(rows.map((row) => row.game)).toEqual([
          expect.objectContaining({ id: active.id, state: '{"secret":1}', finalSummary: null }),
          expect.objectContaining({ id: finished.id, state: null }),
        ]);
        expect(JSON.parse(rows[1]?.game.finalSummary ?? "null")).toEqual(
          finalViews.seats[1]?.summary,
        );
        for (const row of rows) {
          expect(Object.keys(row.game)).not.toContain("setupRng");
          expect(Object.keys(row.game)).not.toContain("finalViews");
          expect(Object.keys(row.game)).not.toContain("writeToken");
        }
      });

      it("raises a user's unread marker, never past the game's version and never down", async () => {
        const user = await human();
        const game = newGame();
        await repos.games.create(game, [player({ userId: user })]);
        await repos.games.applyTransition(game.id, 0, { game: { updatedAt: T0 + 1 } });
        await repos.games.markSeen(game.id, user, 5);
        const seen = async () => (await repos.games.players(game.id))[0]?.lastSeenVersion;
        expect(await seen()).toBe(1);
        await repos.games.markSeen(game.id, user, 0);
        expect(await seen()).toBe(1);
      });

      it("counts the live games a user created, in total and per typed address", async () => {
        const user = await human();
        const create = async (status: NewGame["status"], hash: string) => {
          const game = newGame({ status, createdBy: user });
          await repos.games.create(game, [player({ userId: user })], {
            invites: [{ id: crypto.randomUUID(), inviterId: user, emailHash: hash, expiresAt: T0 }],
          });
        };
        await create("lobby", "pair");
        await create("active", "pair");
        await create("finished", "pair");
        await create("lobby", "other");
        expect(await repos.games.countLiveCreated(user)).toBe(3);
        expect(await repos.games.countLiveCreatedWithInvite(user, "pair")).toBe(2);
        expect(await repos.games.countLiveCreatedWithInvite(user, "none")).toBe(0);
      });

      it("keeps a typed address on an open invitation through every non-transition write (A12-S-3)", async () => {
        // Telling a picked invitation (`invite_email` NULL) from a typed one depends on no writer
        // clearing `invite_email` on an `invited` row in an open lobby; the transitions are
        // checked in the lifecycle's unit tests. The explicit marker is M4's.
        const creator = await human();
        const invitee = await human();
        const game = newGame({ createdBy: creator });
        const row = player({
          userId: invitee,
          state: "invited",
          joinedAt: null,
          inviteEmail: "typed@example.org",
        });
        await repos.games.create(game, [player({ userId: creator }), row]);
        await repos.games.markSeen(game.id, invitee, 0);
        await repos.nudges.claim(row.id, T0 + 1, { idleSince: T0 + 1, nudgedBefore: T0 + 1 });
        const [stored] = await target.sql(
          "SELECT state, invite_email FROM game_players WHERE id = ?",
          row.id,
        );
        expect(stored).toEqual({ state: "invited", invite_email: "typed@example.org" });
      });

      it("counts the live games a user created with a picked past opponent (A12)", async () => {
        const user = await human();
        const other = await human();
        const create = async (status: NewGame["status"], row: Partial<NewGamePlayer>) => {
          const game = newGame({ status, createdBy: user });
          await repos.games.create(game, [player({ userId: user }), player(row)]);
        };
        // Counted: joined rows (picked or accepted), and an invitation picked by id.
        await create("lobby", { userId: other, state: "joined", joinedVia: "added" });
        await create("active", { userId: other, state: "playing", seat: 1 });
        await create("lobby", { userId: other, state: "invited", joinedAt: null });
        // Not counted: an ended game, an open typed invitation, another creator's game, and a
        // picked invitation declined in a lobby that stays open (the accepted undercount).
        await create("finished", { userId: other, state: "out", seat: 1 });
        await create("lobby", {
          userId: other,
          state: "invited",
          joinedAt: null,
          inviteEmail: "typed@example.org",
        });
        await create("lobby", { userId: other, state: "declined", joinedAt: null });
        const theirs = newGame({ createdBy: other });
        await repos.games.create(theirs, [player({ userId: other }), player({ userId: user })]);
        expect(await repos.games.countLiveCreatedWithUser(user, other)).toBe(3);
        expect(await repos.games.countLiveCreatedWithUser(other, user)).toBe(1);
        expect(await repos.games.countLiveCreatedWithUser(user, "nobody")).toBe(0);
      });

      it("never counts a typed row that lost its address while the game is live (A12-S2-1)", async () => {
        // A typed address that resolves to `x`, then (a) dropped at a start and (b) declined in a
        // three-seat lobby that stays open: both clear `invite_email` and keep `user_id`. Neither
        // may count toward the (creator, x) pair, or the cap would tie the address to x (Q3).
        const creator = await human();
        const x = await human();
        const typed = () =>
          player({
            userId: x,
            state: "invited",
            joinedAt: null,
            inviteEmail: "typed@example.org",
          });

        const started = newGame({ createdBy: creator, seats: 3 });
        const droppedRow = typed();
        const added = player({ userId: await human(), joinedVia: "added" });
        await repos.games.create(started, [player({ userId: creator }), added, droppedRow]);
        expect(
          await repos.games.applyTransition(started.id, 0, {
            game: { status: "active", state: "{}", startedAt: T0, updatedAt: T0 },
            updatePlayers: [
              { id: droppedRow.id, set: { state: "dropped", seat: null, inviteEmail: null } },
            ],
          }),
        ).toBe("ok");

        const open = newGame({ createdBy: creator, seats: 3 });
        const declinedRow = typed();
        const waiting = player({ userId: await human(), state: "invited", joinedAt: null });
        await repos.games.create(open, [player({ userId: creator }), declinedRow, waiting]);
        expect(
          await repos.games.applyTransition(open.id, 0, {
            game: { updatedAt: T0 },
            updatePlayers: [{ id: declinedRow.id, set: { state: "declined", inviteEmail: null } }],
          }),
        ).toBe("ok");

        const rows = await target.sql(
          "SELECT g.status, p.state, p.invite_email FROM game_players p JOIN games g ON g.id = p.game_id WHERE p.user_id = ? ORDER BY g.status",
          x,
        );
        expect(rows).toEqual([
          { status: "active", state: "dropped", invite_email: null },
          { status: "lobby", state: "declined", invite_email: null },
        ]);
        expect(await repos.games.countLiveCreatedWithUser(creator, x)).toBe(0);
      });

      it("writes past opponents only with the winning transition, and never for a blocked pair", async () => {
        const [a, b, c] = [await human(), await human(), await human()];
        await target.sql(
          "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
          c,
          a,
          T0,
        );
        const game = newGame();
        await repos.games.create(game, []);
        const pairs = [
          { userId: a, otherId: b, lastFinishedAt: T0 },
          { userId: b, otherId: a, lastFinishedAt: T0 },
          { userId: a, otherId: c, lastFinishedAt: T0 },
          { userId: c, otherId: a, lastFinishedAt: T0 },
        ];
        expect(
          await repos.games.applyTransition(game.id, 0, {
            game: { updatedAt: T0 },
            pastOpponents: pairs,
          }),
        ).toBe("ok");
        expect(
          await repos.games.applyTransition(game.id, 0, {
            game: { updatedAt: T0 },
            pastOpponents: pairs.map((p) => ({ ...p, lastFinishedAt: T0 + 9 })),
          }),
        ).toBe("stale");
        const rows = await target.sql(
          "SELECT user_id, other_id, last_finished_at FROM past_opponents WHERE user_id IN (?, ?, ?) ORDER BY user_id, other_id",
          a,
          b,
          c,
        );
        expect(rows).toEqual(
          [
            { user_id: a, other_id: b, last_finished_at: T0 },
            { user_id: b, other_id: a, last_finished_at: T0 },
          ].sort((x, y) => (x.user_id < y.user_id ? -1 : 1)),
        );
        // A later finish refreshes the pair.
        expect(
          await repos.games.applyTransition(game.id, 1, {
            game: { updatedAt: T0 },
            pastOpponents: pairs.slice(0, 1).map((p) => ({ ...p, lastFinishedAt: T0 + 5 })),
          }),
        ).toBe("ok");
        const [refreshed] = await target.sql(
          "SELECT last_finished_at FROM past_opponents WHERE user_id = ? AND other_id = ?",
          a,
          b,
        );
        expect(refreshed?.["last_finished_at"]).toBe(T0 + 5);
      });
    });

    describe("rematches (05 `POST /api/v1/games/:id/rematch`, alpha A15)", () => {
      const human = async () => {
        const id = crypto.randomUUID();
        await repos.users.create({ id, email: address(id), createdAt: T0, updatedAt: T0 });
        return id;
      };

      /** A finished game, and a rematch of it ready to insert: its row, players and extras. */
      async function finishedAndRematch() {
        const finished = newGame({ status: "finished", startedAt: T0, endedAt: T0 + 1 });
        await repos.games.create(finished, [player({ seat: 0, state: "out" })]);
        return { finishedId: finished.id, ...rematchOf(await human()) };
      }

      function rematchOf(creator: string) {
        const game = newGame({ createdBy: creator, createdAt: T0 + 2 });
        const players = [player({ userId: creator, joinedVia: "creator" }), player()];
        const extras = {
          resources: [{ kind: "dictionary", resourceId: "enable", version: 1 }],
          invites: [
            { id: crypto.randomUUID(), inviterId: creator, emailHash: "h", expiresAt: T0 + 9 },
          ],
        };
        return { game, players, extras };
      }

      /** Everything a created game wrote: its row, players, resources and invites. */
      async function written(gameId: string) {
        return {
          game: await repos.games.get(gameId),
          players: (await repos.games.players(gameId)).length,
          resources: (await repos.games.resources(gameId)).length,
          invites: (await target.sql("SELECT id FROM invites WHERE game_id = ?", gameId)).length,
        };
      }

      const linkOf = async (gameId: string) => (await repos.games.get(gameId))?.rematchGameId;

      it("creates the rematch with everything it has and links it, without a transition", async () => {
        const { finishedId, game, players, extras } = await finishedAndRematch();
        const before = await repos.games.get(finishedId);
        expect(await repos.games.createRematch(finishedId, game, players, extras)).toBe(true);
        const rows = await written(game.id);
        expect(rows.game).toMatchObject({ ...game, version: 0, rematchGameId: null });
        expect(rows).toMatchObject({ players: 2, resources: 1, invites: 1 });
        // Only the link changed: the finished game's version and write token are as they were.
        expect(await repos.games.get(finishedId)).toEqual({ ...before, rematchGameId: game.id });
      });

      it("creates nothing once the game has a live rematch, or isn't finished, or doesn't exist", async () => {
        const { finishedId, game, players, extras } = await finishedAndRematch();
        expect(await repos.games.createRematch(finishedId, game, players, extras)).toBe(true);
        const second = rematchOf(await human());
        expect(
          await repos.games.createRematch(finishedId, second.game, second.players, second.extras),
        ).toBe(false);
        expect(await written(second.game.id)).toEqual({
          game: null,
          players: 0,
          resources: 0,
          invites: 0,
        });
        expect(await linkOf(finishedId)).toBe(game.id);

        const active = newGame({ status: "active", startedAt: T0 });
        await repos.games.create(active, []);
        for (const id of [active.id, crypto.randomUUID()]) {
          const other = rematchOf(await human());
          expect(await repos.games.createRematch(id, other.game, other.players, other.extras)).toBe(
            false,
          );
          expect((await written(other.game.id)).game).toBeNull();
        }
        expect(await linkOf(active.id)).toBeNull();
      });

      it("creates nothing and links nothing when one of its rows is refused", async () => {
        const { finishedId, game } = await finishedAndRematch();
        const user = await human();
        await expect(
          repos.games.createRematch(finishedId, game, [
            player({ userId: user }),
            player({ userId: user }),
          ]),
        ).rejects.toThrow();
        expect((await written(game.id)).game).toBeNull();
        expect(await linkOf(finishedId)).toBeNull();
      });

      it("refuses a game as the rematch of a second game: a rematch belongs to one game", async () => {
        const { finishedId, game, players } = await finishedAndRematch();
        expect(await repos.games.createRematch(finishedId, game, players)).toBe(true);
        const other = await finishedAndRematch();
        // The unique index on `rematch_game_id`: the same game id can't be linked twice.
        // (Wrapped: an adapter's `sql` may throw before it returns a promise.)
        await expect(
          (async () =>
            target.sql(
              "UPDATE games SET rematch_game_id = ? WHERE id = ?",
              game.id,
              other.finishedId,
            ))(),
        ).rejects.toThrow();
        expect(await linkOf(other.finishedId)).toBeNull();
      });

      // On Node the calls interleave only at await points (one connection); on D1 they are real
      // concurrent requests. Either way the conditional link decides the race.
      it("of rematches started together for one game, exactly one is created, and no row of the others is left", async () => {
        for (let round = 0; round < 5; round++) {
          const finished = newGame({ status: "finished", startedAt: T0, endedAt: T0 + 1 });
          await repos.games.create(finished, []);
          const contenders = await Promise.all(
            [0, 1, 2, 3].map(async () => rematchOf(await human())),
          );
          const results = await Promise.all(
            contenders.map(({ game, players, extras }) =>
              repos.games.createRematch(finished.id, game, players, extras),
            ),
          );
          expect(results.filter((result) => result)).toHaveLength(1);
          const winner = contenders[results.indexOf(true)];
          expect(await linkOf(finished.id)).toBe(winner?.game.id);
          for (const contender of contenders) {
            const rows = await written(contender.game.id);
            if (contender === winner) expect(rows.players).toBe(2);
            else expect(rows).toEqual({ game: null, players: 0, resources: 0, invites: 0 });
          }
        }
      });

      /** Links a stored game as the finished game's rematch, by creating it through the repo. */
      async function linked(finishedId: string, overrides: Partial<NewGame>) {
        const made = rematchOf(await human());
        const game = { ...made.game, ...overrides };
        expect(await repos.games.createRematch(finishedId, game, made.players)).toBe(true);
        return game.id;
      }

      it("replaces a rematch that ended unplayed: cancelled or expired with no action, or any declined ending", async () => {
        const cases: [Partial<NewGame>, number][] = [
          [{ status: "cancelled", endReason: "cancelled" }, 0],
          [{ status: "expired", endReason: "expired" }, 0],
          [{ status: "declined", endReason: "declined" }, 0],
          // A three-seat game, or a timeout path, that ended declined after one action: the
          // decliner refused before acting (02 §2.1 rule 9), so it never got going (A15-R2-1).
          [{ status: "declined", endReason: "declined", startedAt: T0 }, 1],
        ];
        for (const [overrides, actions] of cases) {
          const status = overrides.status;
          const { finishedId } = await finishedAndRematch();
          const old = await linked(finishedId, overrides);
          if (actions > 0) {
            await target.sql("UPDATE games SET action_count = ? WHERE id = ?", actions, old);
          }
          const next = rematchOf(await human());
          expect(
            await repos.games.createRematch(finishedId, next.game, next.players, next.extras),
          ).toBe(true);
          expect(await linkOf(finishedId)).toBe(next.game.id);
          expect((await written(next.game.id)).players).toBe(2);
          // The replaced game stays as it was, only no longer linked.
          expect((await repos.games.get(old))?.status).toBe(status);
        }
      });

      it("never replaces a rematch that is live, was played, or an operator cancelled", async () => {
        const cases: [Partial<NewGame>, number][] = [
          [{ status: "lobby" }, 0],
          [{ status: "active", startedAt: T0 }, 0],
          [{ status: "finished", startedAt: T0, endedAt: T0 + 1 }, 0],
          // Cancelled or expired after someone acted: played, so it stays.
          [{ status: "cancelled", endReason: "cancelled", startedAt: T0 }, 2],
          [{ status: "expired", endReason: "expired" }, 2],
          // An operator's cancel is never unplayed, moves or not (A15-S2-1).
          [{ status: "cancelled", endReason: "operator_cancelled", startedAt: T0 }, 0],
        ];
        for (const [overrides, actions] of cases) {
          const { finishedId } = await finishedAndRematch();
          const old = await linked(finishedId, overrides);
          if (actions > 0) {
            await target.sql("UPDATE games SET action_count = ? WHERE id = ?", actions, old);
          }
          const next = rematchOf(await human());
          expect(
            await repos.games.createRematch(finishedId, next.game, next.players, next.extras),
          ).toBe(false);
          expect(await written(next.game.id)).toEqual({
            game: null,
            players: 0,
            resources: 0,
            invites: 0,
          });
          expect(await linkOf(finishedId)).toBe(old);
        }
      });

      it("of replacements started together, exactly one is created, and no row of the others is left", async () => {
        for (let round = 0; round < 3; round++) {
          const { finishedId } = await finishedAndRematch();
          await linked(finishedId, { status: "expired" });
          const contenders = await Promise.all(
            [0, 1, 2, 3].map(async () => rematchOf(await human())),
          );
          const results = await Promise.all(
            contenders.map(({ game, players, extras }) =>
              repos.games.createRematch(finishedId, game, players, extras),
            ),
          );
          expect(results.filter((result) => result)).toHaveLength(1);
          const winner = contenders[results.indexOf(true)];
          expect(await linkOf(finishedId)).toBe(winner?.game.id);
          for (const contender of contenders) {
            if (contender === winner) continue;
            expect(await written(contender.game.id)).toEqual({
              game: null,
              players: 0,
              resources: 0,
              invites: 0,
            });
          }
        }
      });

      it("reads a rematch's state for one user: a few columns and that user's own row", async () => {
        const creator = await human();
        const other = await human();
        const game = newGame({ status: "lobby", createdBy: creator });
        await repos.games.create(game, [
          player({ userId: creator, joinedVia: "creator" }),
          player({ userId: other, state: "invited", joinedAt: null }),
        ]);
        expect(await repos.games.rematchRead(game.id, other)).toEqual({
          game: { id: game.id, status: "lobby", createdAt: T0, actionCount: 0, endReason: null },
          viewerState: "invited",
          viewerDelivery: "normal",
        });
        expect((await repos.games.rematchRead(game.id, creator))?.viewerState).toBe("joined");
        expect((await repos.games.rematchRead(game.id, await human()))?.viewerState).toBeNull();
        expect(await repos.games.rematchRead(crypto.randomUUID(), creator)).toBeNull();
      });
    });

    describe("write_token transitions (03 §5.2)", () => {
      it("applies a transition and every dependent write", async () => {
        const ids = await activeGame(repos);
        const writes = move(ids, 1, 0, "first");
        expect(await repos.games.applyTransition(ids.gameId, 0, writes)).toBe("ok");

        const game = await repos.games.get(ids.gameId);
        expect(game).toMatchObject({ ...writes.game, version: 1 });
        expect(game?.writeToken).toMatch(/^[0-9a-f-]{36}$/u);
        expect(bySeat(await repos.games.players(ids.gameId))).toEqual([
          { seat: 0, toAct: 0, toActSince: null, actedOnce: 1, score: 1 },
          { seat: 1, toAct: 1, toActSince: T0 + 1, actedOnce: 0, score: null },
        ]);
        expect(await repos.games.actions(ids.gameId)).toEqual([
          { ...writes.insertActions[0], gameId: ids.gameId, rng: null, via: "app" },
        ]);
      });

      it("inserts players only with the winning transition", async () => {
        const game = newGame();
        await repos.games.create(game, [player({ joinedVia: "creator" })]);
        const joiner = player({ joinedVia: "join_link" });
        const writes = { game: { updatedAt: T0 + 1 }, insertPlayers: [joiner] };
        expect(await repos.games.applyTransition(game.id, 0, writes)).toBe("ok");
        const again = { game: { updatedAt: T0 + 2 }, insertPlayers: [player()] };
        expect(await repos.games.applyTransition(game.id, 0, again)).toBe("stale");
        const rows = await repos.games.players(game.id);
        expect(rows.map((row) => row.id)).toContain(joiner.id);
        expect(rows).toHaveLength(2);
      });

      it("increases the version by exactly one per accepted transition", async () => {
        const ids = await activeGame(repos);
        for (let seq = 1; seq <= 4; seq++) {
          const result = await repos.games.applyTransition(
            ids.gameId,
            seq - 1,
            move(ids, seq, (seq - 1) % 2, `m${String(seq)}`),
          );
          expect(result).toBe("ok");
          expect((await repos.games.get(ids.gameId))?.version).toBe(seq);
        }
        expect((await repos.games.actions(ids.gameId)).map((action) => action.seq)).toEqual([
          1, 2, 3, 4,
        ]);
      });

      it("a stale transition writes nothing", async () => {
        const ids = await activeGame(repos);
        expect(await repos.games.applyTransition(ids.gameId, 0, move(ids, 1, 0, "a"))).toBe("ok");
        const before = {
          game: await repos.games.get(ids.gameId),
          players: await repos.games.players(ids.gameId),
          actions: await repos.games.actions(ids.gameId),
        };
        expect(await repos.games.applyTransition(ids.gameId, 0, move(ids, 2, 1, "late"))).toBe(
          "stale",
        );
        expect({
          game: await repos.games.get(ids.gameId),
          players: await repos.games.players(ids.gameId),
          actions: await repos.games.actions(ids.gameId),
        }).toEqual(before);
      });

      it("a transition on an unknown game is stale", async () => {
        const result = await repos.games.applyTransition(crypto.randomUUID(), 0, {
          game: { updatedAt: T0 },
          insertPlayers: [player()],
        });
        expect(result).toBe("stale");
      });

      // On Node the four calls interleave only at await points (one connection); on D1 they are
      // real concurrent requests. Either way the version check and token guard decide the race.
      it("of transitions started together from one version, exactly one wins, and the database matches it exactly", async () => {
        for (let round = 0; round < 10; round++) {
          const ids = await activeGame(repos);
          const contenders = [0, 1, 2, 3].map((n) => move(ids, 1, 0, `contender-${String(n)}`));
          const results = await Promise.all(
            contenders.map((writes) => repos.games.applyTransition(ids.gameId, 0, writes)),
          );
          expect(results.filter((result) => result === "ok")).toHaveLength(1);
          const winner = contenders[results.indexOf("ok")];

          const game = await repos.games.get(ids.gameId);
          expect(game).toMatchObject({ ...winner?.game, version: 1 });
          const actions = await repos.games.actions(ids.gameId);
          expect(actions).toEqual([
            { ...winner?.insertActions[0], gameId: ids.gameId, rng: null, via: "app" },
          ]);
          expect(bySeat(await repos.games.players(ids.gameId))).toEqual([
            { seat: 0, toAct: 0, toActSince: null, actedOnce: 1, score: 1 },
            { seat: 1, toAct: 1, toActSince: T0 + 1, actedOnce: 0, score: null },
          ]);
        }
      });

      it("a duplicate action aborts the whole transition", async () => {
        const ids = await activeGame(repos);
        expect(await repos.games.applyTransition(ids.gameId, 0, move(ids, 1, 0, "a"))).toBe("ok");
        const before = await repos.games.get(ids.gameId);
        // Right version, but seq 1 again: PRIMARY KEY(game_id, seq) refuses it, and the version
        // bump in the same batch rolls back with it.
        await expect(
          repos.games.applyTransition(ids.gameId, 1, move(ids, 1, 1, "dup")),
        ).rejects.toThrow();
        expect(await repos.games.get(ids.gameId)).toEqual(before);
        expect(await repos.games.actions(ids.gameId)).toHaveLength(1);
      });

      it("never touches another game's players", async () => {
        const ids = await activeGame(repos);
        const other = await activeGame(repos);
        const before = await repos.games.players(other.gameId);
        const writes = {
          game: { updatedAt: T0 + 1 },
          updatePlayers: [{ id: other.seat0, set: { score: 99 } }],
        };
        expect(await repos.games.applyTransition(ids.gameId, 0, writes)).toBe("ok");
        expect(await repos.games.players(other.gameId)).toEqual(before);
      });
    });
  });
}
