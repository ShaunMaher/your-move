/**
 * The transition race suite (docs/spec/03-architecture.md §5.2, 10 M3): concurrent lifecycle
 * requests from one game version, through the real app over a runtime's repositories, so it runs
 * on both drivers. Every request of a race loads the game before any of them writes (a barrier on
 * `GameRepo.load`), so all of them pass the version check and reach `applyTransition`: exactly one
 * wins, the store answers `stale` to every other, which answers `409 STALE_GAME`, and the database
 * holds exactly the winner's writes — none of a loser's, on its own row or any other — with the
 * version moved by one and a log that replays to the stored state. Exported as
 * `@your-move/server/testing`; never part of a runtime build.
 *
 * The game is the caller's (this package never imports one): a type for two and three players
 * whose first round has every seat in `toAct` at once, like the reference game (02 §7.6), with a
 * legal move for a seat read from that seat's view.
 */
import type { AnyGameDefinition, GameEnvelope } from "@your-move/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { normaliseAddress } from "../accounts/email.js";
import { createApp, type App } from "../app.js";
import { parseIp } from "../auth/client-ip.js";
import { createSession } from "../auth/session.js";
import { parseConfig } from "../config/parse.js";
import type {
  GamePlayerRecord,
  GameWriteSet,
  LoadedGame,
  Repositories,
} from "../db/repositories.js";
import { createConsoleEmailSender } from "../email/sender.js";
import { createJsonLogger } from "../log.js";
import { DISABLED_PUSH_SENDER } from "../push/sender.js";
import type { InstalledGame } from "./registry.js";
import { replayState } from "./replay.js";
import { NO_DICTIONARIES } from "./resources.js";

/** The game the races play, supplied by the caller. */
export interface RaceGame {
  /** The installed games; the app is built with `type` alone, which must be among them. */
  readonly installed: readonly InstalledGame[];
  readonly type: string;
  /** A legal move for `seat`, in `toAct`, read from that seat's own view. */
  legalMove(view: unknown, seat: number): unknown;
}

const ORIGIN = "https://play.example.org";
const ENV = {
  PUBLIC_URL: ORIGIN,
  APP_SECRET: btoa("race-contract-only-0123456789abcdef"),
  EMAIL_PROVIDER: "resend",
  EMAIL_API_KEY: "unused",
  EMAIL_FROM: "no-reply@example.org",
  OPERATOR_CONTACT: "ops@example.org",
  // On, so a child's own session can act in the household races (06 §9.1).
  CHILD_PROFILES: "true",
};

/** How long the barrier waits for every request of a race before letting them through anyway. */
const BARRIER_TIMEOUT_MS = 5000;

/**
 * The runtime's repositories with a barrier on `games.load` and a count of `stale` transitions.
 * While armed for `parties`, each of the first `parties` loads waits until all have read the game.
 */
function racing(repos: Repositories) {
  let barrier: {
    parties: number;
    arrived: number;
    open: () => void;
    opened: Promise<void>;
  } | null = null;
  let stale = 0;
  let created: ((gameId: string) => void) | null = null;
  /**
   * Orders a block between a transition's read of the blocks and its write (the household races):
   * the block is written once blocks have been read, and a transition carrying the household
   * guard waits until the block is written.
   */
  let blockBetween: {
    read: () => void;
    wasRead: Promise<void>;
    written: () => void;
    wasWritten: Promise<void>;
  } | null = null;
  /**
   * Orders a join against a link change (a rotation or revoke, which is no transition): `link`
   * holds the join's transition until the link has changed; `join` holds the link change until a
   * transition has been applied.
   */
  let first: { who: "link" | "join"; release: () => void; released: Promise<void> } | null = null;
  /**
   * While set, the first transition it matches waits until another transition (matching or not)
   * has been tried.
   */
  let holding: {
    matches: (writes: GameWriteSet) => boolean;
    held: boolean;
    release: () => void;
    released: Promise<void>;
  } | null = null;
  const games: Repositories["games"] = {
    ...repos.games,
    async create(...args) {
      await repos.games.create(...args);
      created?.(args[0].id);
      created = null;
    },
    async load(id): Promise<LoadedGame | null> {
      const loaded = await repos.games.load(id);
      const current = barrier;
      if (current !== null && current.arrived < current.parties) {
        current.arrived += 1;
        if (current.arrived === current.parties) current.open();
        await current.opened;
      }
      return loaded;
    },
    async applyTransition(...args) {
      if ((args[2].requireNoBlocks ?? []).length > 0) await blockBetween?.wasWritten;
      const order = first;
      if (order?.who === "link" && args[2].requireJoinLink !== undefined) await order.released;
      const gate = holding;
      const held = gate !== null && !gate.held && gate.matches(args[2]);
      if (held) {
        gate.held = true;
        await gate.released;
      }
      const result = await repos.games.applyTransition(...args);
      if (result === "stale") stale += 1;
      // Any other transition, applied or stale, lets the held one through.
      if (gate !== null && !held) gate.release();
      if (order?.who === "join") order.release();
      return result;
    },
  };
  /** A link change, ordered by `first`. */
  const linkChange = async <T>(change: () => Promise<T>): Promise<T> => {
    const order = first;
    if (order?.who === "join") await order.released;
    const result = await change();
    if (order?.who === "link") order.release();
    return result;
  };
  const joinLinks: Repositories["joinLinks"] = {
    ...repos.joinLinks,
    put: (...args) => linkChange(() => repos.joinLinks.put(...args)),
    revoke: (...args) => linkChange(() => repos.joinLinks.revoke(...args)),
  };
  const users: Repositories["users"] = {
    ...repos.users,
    async blocksAmong(...args) {
      const found = await repos.users.blocksAmong(...args);
      blockBetween?.read();
      return found;
    },
    async block(...args) {
      const order = blockBetween;
      await order?.wasRead;
      await repos.users.block(...args);
      order?.written();
    },
  };
  return {
    repos: { ...repos, games, joinLinks, users },
    /** The id of the next game created, once it is stored. */
    nextCreated(): Promise<string> {
      return new Promise((resolve) => {
        created = resolve;
      });
    },
    /**
     * Runs the requests of one race through the barrier; returns their answers and the stale
     * count. `hold` picks a transition that waits, after every request has loaded the game, until
     * another has been applied: so each side of a race can be made the winner.
     */
    async race<T>(
      requests: readonly (() => Promise<T>)[],
      options: {
        readonly hold?: (writes: GameWriteSet) => boolean;
        /** Which of a join and a link change goes first (see `first`). */
        readonly first?: "link" | "join";
        /**
         * Writes a block between a transition's read of the blocks and its write (see
         * `blockBetween`), without the load barrier, which would wait on the block.
         */
        readonly blockBetween?: boolean;
      } = {},
    ): Promise<{ answers: T[]; stale: number }> {
      let open = (): void => undefined;
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      let release = (): void => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let releaseFirst = (): void => undefined;
      const firstReleased = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let read = (): void => undefined;
      const wasRead = new Promise<void>((resolve) => {
        read = resolve;
      });
      let written = (): void => undefined;
      const wasWritten = new Promise<void>((resolve) => {
        written = resolve;
      });
      const timer = setTimeout(() => {
        open();
        release();
        releaseFirst();
        read();
        written();
      }, BARRIER_TIMEOUT_MS);
      blockBetween = options.blockBetween === true ? { read, wasRead, written, wasWritten } : null;
      first =
        options.first === undefined
          ? null
          : { who: options.first, release: releaseFirst, released: firstReleased };
      barrier =
        options.blockBetween === true
          ? null
          : { parties: requests.length, arrived: 0, open, opened };
      holding =
        options.hold === undefined
          ? null
          : { matches: options.hold, held: false, release, released };
      stale = 0;
      try {
        const answers = await Promise.all(requests.map((request) => request()));
        return { answers, stale };
      } finally {
        clearTimeout(timer);
        barrier = null;
        holding = null;
        first = null;
        blockBetween = null;
      }
    },
  };
}

/** One migrated database of a runtime adapter, for the whole suite. */
interface RaceTarget {
  readonly repos: Repositories;
  close(): Promise<void>;
}

interface Player {
  readonly id: string;
  readonly email: string;
  readonly cookie: string;
}

interface Answer {
  readonly status: number;
  readonly body: { game?: GameEnvelope; view?: unknown; error?: { code: string } } | null;
}

/** The race suite on one adapter, playing the caller's game. */
export function gameRaceContract(
  name: string,
  connect: () => Promise<RaceTarget>,
  game: RaceGame,
): void {
  describe(`transition races (03 §5.2): ${name}`, () => {
    let target: RaceTarget;
    let races: ReturnType<typeof racing>;
    let repos: Repositories;
    let app: App;
    let clock = Date.UTC(2026, 0, 1, 9);

    // Only the race's game: the suite has no resources to offer any other. The suite is the
    // instance here, so it marks the game `childProfiles: true` for the household races (02 §7.3);
    // the game must declare `freeText: false` for that mark to seat a child.
    const installed = game.installed
      .filter((candidate) => candidate.manifest.type === game.type)
      .map((candidate) => ({ ...candidate, childProfiles: true }));

    beforeAll(async () => {
      target = await connect();
      races = racing(target.repos);
      repos = races.repos;
      const now = (): Date => new Date(clock);
      const log = createJsonLogger({ level: "error", now, sink: () => undefined });
      app = createApp({
        platform: {
          repos,
          config: parseConfig(
            { ...ENV, ENABLED_GAMES: game.type },
            {
              runtime: "node",
              installedGames: installed.map((candidate) => ({
                type: candidate.manifest.type,
                enabledByDefault: candidate.enabledByDefault,
              })),
            },
          ),
          log,
          email: createConsoleEmailSender(log, now),
          push: DISABLED_PUSH_SENDER,
          // The join routes' per-IP limit reads it (08 §4.1); every racer shares one address.
          clientIp: () => {
            const ip = parseIp("203.0.113.9");
            return ip === null ? { ok: false, reason: "missing" } : { ok: true, ip };
          },
          dictionaries: NO_DICTIONARIES,
          now,
        },
        games: installed,
        onboardingClaims: 8,
        blockLobbies: 6,
        deletionSteps: 6,
      });
    });

    afterAll(async () => {
      await target.close();
    });

    const player = async (adult: { adultAttestedAge?: number } = {}): Promise<Player> => {
      const id = crypto.randomUUID();
      const email = normaliseAddress(`race-${id}@example.org`);
      if (email === null) throw new Error("not an address");
      await repos.users.createOrGetByEmail({
        id,
        email,
        displayName: "Racer",
        onboardedAt: clock,
        ageAttestedAt: clock,
        ageAttestedMinAge: 13,
        ...(adult.adultAttestedAge === undefined
          ? {}
          : { adultAttestedAt: clock, adultAttestedAge: adult.adultAttestedAge }),
        createdAt: clock,
        updatedAt: clock,
      });
      const token = await createSession(repos, id, clock, undefined);
      return { id, email, cookie: `__Host-sid=${token}` };
    };

    /** A signed-in child profile of `adult` (06 §9.3). */
    const childOf = async (adult: Player): Promise<Player> => {
      const id = crypto.randomUUID();
      await repos.users.create({
        id,
        kind: "child",
        ownerUserId: adult.id,
        displayName: "Leo",
        childConsentAt: clock,
        childConsentVersion: "1",
        onboardedAt: clock,
        createdAt: clock,
        updatedAt: clock,
      });
      const token = await createSession(repos, id, clock, undefined);
      return { id, email: "", cookie: `__Host-sid=${token}` };
    };

    /** An adult-confirmed adult (06 §9.2) and two child profiles of theirs. */
    const household = async (): Promise<{ adult: Player; child: Player; sibling: Player }> => {
      const adult = await player({ adultAttestedAge: 18 });
      return { adult, child: await childOf(adult), sibling: await childOf(adult) };
    };

    const send = async (who: Player, method: string, path: string, body?: unknown) => {
      const response = await app.request(path, {
        method,
        headers: {
          Cookie: who.cookie,
          Origin: ORIGIN,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      const parsed: unknown = text === "" ? null : JSON.parse(text);
      return { status: response.status, body: parsed as Answer["body"] };
    };

    const view = async (who: Player, gameId: string) => {
      const answer = await send(who, "GET", `/api/v1/games/${gameId}`);
      expect(answer.status).toBe(200);
      return answer.body?.view;
    };

    const lobby = async (seats: number, invitees: readonly Player[]) => {
      const creator = await player();
      const created = await send(creator, "POST", "/api/v1/games", {
        gameType: game.type,
        seats,
        invitees: invitees.map((invitee) => ({ email: invitee.email })),
      });
      expect(created.status).toBe(201);
      return { creator, gameId: created.body?.game?.id ?? "" };
    };

    const active = async () => {
      const b = await player();
      const { creator, gameId } = await lobby(2, [b]);
      const accepted = await send(b, "POST", `/api/v1/games/${gameId}/accept`, {
        expectedVersion: 0,
      });
      expect(accepted.body?.game?.status).toBe("active");
      // The seats as the start assigned them: the creator first in `join` order.
      return { a: creator, b, gameId, version: accepted.body?.game?.version ?? -1 };
    };

    const move = async (who: Player, gameId: string, seat: number) =>
      game.legalMove(await view(who, gameId), seat);

    const rows = async (gameId: string) => repos.games.players(gameId);
    const rowOf = (players: readonly GamePlayerRecord[], who: Player) => {
      const row = players.find((candidate) => candidate.userId === who.id);
      if (row === undefined) throw new Error("no row for that player");
      return row;
    };

    /**
     * Exactly one 200, every other answer `409 STALE_GAME`, and the store said `stale` to every
     * loser: the `write_token` guard decided the race, not a check before it.
     */
    const oneWinner = (result: { answers: readonly Answer[]; stale: number }): number => {
      const { answers, stale } = result;
      expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
      for (const answer of answers.filter((a) => a.status !== 200)) {
        expect([answer.status, answer.body?.error?.code]).toEqual([409, "STALE_GAME"]);
      }
      expect(stale).toBe(answers.length - 1);
      return answers.findIndex((answer) => answer.status === 200);
    };

    const definitionOf = (gameVersion: number): AnyGameDefinition | undefined =>
      installed[0]?.engines[gameVersion];

    /** The stored game: version, log, replay and `toAct` rows all agree (04 invariants 1–3). */
    const consistent = async (gameId: string, version: number) => {
      const stored = await repos.games.get(gameId);
      const players = await rows(gameId);
      const actions = await repos.games.actions(gameId);
      expect(stored?.version).toBe(version);
      expect(actions.map((action) => action.seq)).toEqual(
        Array.from({ length: stored?.actionCount ?? 0 }, (_, i) => i + 1),
      );
      const definition = stored === null ? undefined : definitionOf(stored.gameVersion);
      if (stored?.state != null && definition !== undefined) {
        const state = replayState(definition, stored, actions);
        expect(JSON.stringify(state)).toBe(stored.state);
        const toAct = stored.status === "active" ? definition.toAct(state) : [];
        expect(
          players
            .filter((row) => row.toAct === 1)
            .map((row) => row.seat)
            .sort(),
        ).toEqual([...toAct].sort());
      }
      return { game: stored, players, actions };
    };

    it("two moves from one version: exactly one is made", async () => {
      for (let round = 0; round < 5; round++) {
        const { a, b, gameId, version } = await active();
        const moves = [await move(a, gameId, 0), await move(b, gameId, 1)];
        const before = await rows(gameId);
        const result = await races.race(
          [a, b].map(
            (who, seat) => () =>
              send(who, "POST", `/api/v1/games/${gameId}/actions`, {
                expectedVersion: version,
                action: moves[seat],
              }),
          ),
        );
        const winner = oneWinner(result);
        const { actions, players } = await consistent(gameId, version + 1);
        expect(actions.map((action) => action.seat)).toEqual([winner]);
        // Nothing of the loser's own transition: not its first action, not its seen marker.
        const loser = winner === 0 ? b : a;
        expect(rowOf(players, loser).actedOnce).toBe(0);
        expect(rowOf(players, loser).lastSeenVersion).toBe(rowOf(before, loser).lastSeenVersion);
      }
    });

    it("the same move submitted three times is made once (double-submit protection)", async () => {
      const { a, gameId, version } = await active();
      const action = await move(a, gameId, 0);
      const result = await races.race(
        [0, 1, 2].map(
          () => () =>
            send(a, "POST", `/api/v1/games/${gameId}/actions`, {
              expectedVersion: version,
              action,
            }),
        ),
      );
      oneWinner(result);
      expect((await consistent(gameId, version + 1)).actions).toHaveLength(1);
    });

    it("a move against a decline: exactly one happens", async () => {
      for (let round = 0; round < 5; round++) {
        const { a, b, gameId, version } = await active();
        const action = await move(a, gameId, 0);
        const before = await rows(gameId);
        const winner = oneWinner(
          await races.race([
            () =>
              send(a, "POST", `/api/v1/games/${gameId}/actions`, {
                expectedVersion: version,
                action,
              }),
            () => send(b, "POST", `/api/v1/games/${gameId}/decline`, { expectedVersion: version }),
          ]),
        );
        const { game: stored, actions, players } = await consistent(gameId, version + 1);
        if (winner === 0) {
          expect(stored?.status).toBe("active");
          expect(actions).toHaveLength(1);
          // The decline wrote nothing: b still plays, its marker unmoved.
          expect(rowOf(players, b)).toMatchObject({ state: "playing", outReason: null });
          expect(rowOf(players, b).lastSeenVersion).toBe(rowOf(before, b).lastSeenVersion);
        } else {
          // The framework-only declined ending: nothing logged, the state frozen.
          expect(stored?.status).toBe("declined");
          expect(actions).toHaveLength(0);
          expect(rowOf(players, a)).toMatchObject({ actedOnce: 0, state: "playing" });
          expect(rowOf(players, a).lastSeenVersion).toBe(rowOf(before, a).lastSeenVersion);
        }
      }
    });

    it("start against cancel: exactly one happens", async () => {
      for (let round = 0; round < 5; round++) {
        const b = await player();
        const c = await player();
        const { creator, gameId } = await lobby(3, [b, c]);
        const accepted = await send(b, "POST", `/api/v1/games/${gameId}/accept`, {
          expectedVersion: 0,
        });
        const version = accepted.body?.game?.version ?? -1;
        const winner = oneWinner(
          await races.race(
            ["start", "cancel"].map(
              (transition) => () =>
                send(creator, "POST", `/api/v1/games/${gameId}/${transition}`, {
                  expectedVersion: version,
                }),
            ),
          ),
        );
        const { game: stored, players } = await consistent(gameId, version + 1);
        expect(stored?.status).toBe(winner === 0 ? "active" : "cancelled");
        expect(players.some((row) => row.seat !== null)).toBe(winner === 0);
        // c's unfilled invitation: dropped by a start, left invited by a cancel, never both.
        expect(rowOf(players, c).state).toBe(winner === 0 ? "dropped" : "invited");
      }
    });

    it("accept against cancel: exactly one happens", async () => {
      for (let round = 0; round < 5; round++) {
        const b = await player();
        const { creator, gameId } = await lobby(2, [b]);
        const before = await rows(gameId);
        const winner = oneWinner(
          await races.race([
            () => send(b, "POST", `/api/v1/games/${gameId}/accept`, { expectedVersion: 0 }),
            () => send(creator, "POST", `/api/v1/games/${gameId}/cancel`, { expectedVersion: 0 }),
          ]),
        );
        const { game: stored, players } = await consistent(gameId, 1);
        // The accept that wins starts the game by itself, in the same transition.
        expect(stored?.status).toBe(winner === 0 ? "active" : "cancelled");
        if (winner === 0) {
          expect(rowOf(players, creator).lastSeenVersion).toBe(
            rowOf(before, creator).lastSeenVersion,
          );
        } else {
          expect(rowOf(players, b)).toMatchObject({
            state: "invited",
            joinedAt: null,
            lastSeenVersion: rowOf(before, b).lastSeenVersion,
          });
        }
      }
    });

    /**
     * Two people as past opponents (04 `past_opponents`), written by a transition on a game of
     * their own, as a finished game writes them: no repository writes the pair any other way.
     */
    const pastOpponents = async (a: Player, b: Player) => {
      const id = crypto.randomUUID();
      await target.repos.games.create(
        {
          id,
          gameType: game.type,
          gameVersion: 1,
          options: "{}",
          status: "finished",
          seats: 2,
          turnTimeoutDays: 3,
          seatOrder: "join",
          aiAssistance: "off",
          lastActionAt: clock,
          createdAt: clock,
          updatedAt: clock,
        },
        [],
      );
      const result = await target.repos.games.applyTransition(id, 0, {
        game: { updatedAt: clock },
        pastOpponents: [
          { userId: a.id, otherId: b.id, lastFinishedAt: clock },
          { userId: b.id, otherId: a.id, lastFinishedAt: clock },
        ],
      });
      expect(result).toBe("ok");
    };

    it("the start at creation against the added player's decline: exactly one happens (alpha A12)", async () => {
      for (let round = 0; round < 5; round++) {
        const a = await player();
        const b = await player();
        await pastOpponents(a, b);
        const created = races.nextCreated();
        // Both load version 0 first; then the start or the decline is held, so each side wins.
        const startWins = round % 2 === 0;
        const { answers, stale } = await races.race(
          [
            () =>
              send(a, "POST", "/api/v1/games", {
                gameType: game.type,
                seats: 2,
                invitees: [{ userId: b.id }],
              }),
            async () =>
              send(b, "POST", `/api/v1/games/${await created}/decline`, { expectedVersion: 0 }),
          ],
          {
            hold: (writes) =>
              startWins ? writes.game.status === "declined" : writes.game.status === "active",
          },
        );
        const [creating, declining] = answers;
        const gameId = await created;
        // Creating never fails on a lost start: the creator is shown what won.
        expect(creating?.status).toBe(201);
        expect(stale).toBe(1);
        const { game: stored, players } = await consistent(gameId, 1);
        if (startWins) {
          expect(declining?.status).toBe(409);
          expect(declining?.body?.error?.code).toBe("STALE_GAME");
          expect(stored?.status).toBe("active");
          expect(rowOf(players, b)).toMatchObject({ state: "playing", seat: 1 });
          expect(creating?.body?.game?.status).toBe("active");
        } else {
          // The decline won: the lobby ends declined, never started, no seats, no state.
          expect(declining?.status).toBe(204);
          expect(stored).toMatchObject({ status: "declined", state: null, setupRng: null });
          expect(players.every((row) => row.seat === null)).toBe(true);
          expect(rowOf(players, b).state).toBe("declined");
          expect(creating?.body?.game?.status).toBe("declined");
        }
        clock += 1;
      }
    });

    it("two accepts racing for the start: one wins, the other retries and starts the game", async () => {
      const b = await player();
      const c = await player();
      const { gameId } = await lobby(3, [b, c]);
      const before = await rows(gameId);
      const winner = oneWinner(
        await races.race(
          [b, c].map(
            (who) => () =>
              send(who, "POST", `/api/v1/games/${gameId}/accept`, { expectedVersion: 0 }),
          ),
        ),
      );
      const after = await consistent(gameId, 1);
      expect(after.game?.status).toBe("lobby");
      expect(after.game?.state).toBeNull();
      const loser = [b, c][1 - winner];
      if (loser === undefined) throw new Error("no loser");
      expect(rowOf(after.players, loser)).toEqual(rowOf(before, loser));
      const retried = await send(loser, "POST", `/api/v1/games/${gameId}/accept`, {
        expectedVersion: 1,
      });
      expect(retried.body?.game?.status).toBe("active");
      await consistent(gameId, 2);
      clock += 1;
    });

    /** A lobby with a join link asked for at creation, and the link's token (alpha A18). */
    const linkedLobby = async (seats: number, invitees: readonly Player[]) => {
      const creator = await player();
      const created = await send(creator, "POST", "/api/v1/games", {
        gameType: game.type,
        seats,
        invitees: invitees.map((invitee) => ({ email: invitee.email })),
        joinLink: true,
      });
      expect(created.status).toBe(201);
      const url = (created.body as { joinLinkUrl?: string } | null)?.joinLinkUrl ?? "";
      return { creator, gameId: created.body?.game?.id ?? "", token: url.split("#")[1] ?? "" };
    };

    it("join against join for the last open seat: one joins, the other's retry finds it full", async () => {
      for (let round = 0; round < 3; round++) {
        const { gameId, token } = await linkedLobby(2, []);
        const joiners = [await player(), await player()];
        const { answers, stale } = await races.race(
          joiners.map((who) => () => send(who, "POST", "/api/v1/join", { token })),
        );
        // The server retried the loser (03 §5.2): it never sees STALE_GAME, only the full game.
        expect(answers.map((answer) => answer.status).sort()).toEqual([200, 404]);
        expect(stale).toBe(1);
        const winner = answers.findIndex((answer) => answer.status === 200);
        const { game: stored, players } = await consistent(gameId, 1);
        expect(stored?.status).toBe("lobby");
        expect(players.filter((row) => row.state === "joined")).toHaveLength(2);
        const joined = joiners[winner];
        if (joined === undefined) throw new Error("no winner");
        expect(rowOf(players, joined).joinedVia).toBe("join_link");
        expect(players.some((row) => row.userId === joiners[1 - winner]?.id)).toBe(false);
        clock += 1;
      }
    });

    it("remove against a join accepting the same invitation: exactly one happens", async () => {
      for (let round = 0; round < 4; round++) {
        const b = await player();
        const { creator, gameId, token } = await linkedLobby(3, [b]);
        const before = await rows(gameId);
        const removeWins = round % 2 === 0;
        const { answers, stale } = await races.race(
          [
            () =>
              send(creator, "POST", `/api/v1/games/${gameId}/remove-seat`, {
                expectedVersion: 0,
                playerId: rowOf(before, b).id,
              }),
            () => send(b, "POST", "/api/v1/join", { token }),
          ],
          {
            hold: (writes) =>
              (writes.updatePlayers ?? []).some((update) =>
                removeWins ? update.set.state === "joined" : update.set.state === "removed",
              ),
          },
        );
        const [removing, joining] = answers;
        expect(stale).toBe(1);
        const { players } = await consistent(gameId, 1);
        if (removeWins) {
          expect(removing?.status).toBe(200);
          // Removed: the join's retry is the link's 404 (a removal sticks, 06 §6.8).
          expect(joining?.status).toBe(404);
          expect(rowOf(players, b).state).toBe("removed");
        } else {
          expect([removing?.status, removing?.body?.error?.code]).toEqual([409, "STALE_GAME"]);
          expect(joining?.status).toBe(200);
          expect(rowOf(players, b)).toMatchObject({ state: "joined", joinedVia: "invitation" });
        }
        clock += 1;
      }
    });

    it.each(["rotate", "revoke"] as const)(
      "join against a %s of its link: either the join comes first, or it finds the link gone",
      async (change) => {
        for (const linkFirst of [true, false]) {
          const { creator, gameId, token } = await linkedLobby(3, []);
          const b = await player();
          const { answers, stale } = await races.race(
            [
              () => send(b, "POST", "/api/v1/join", { token }),
              () =>
                send(
                  creator,
                  change === "rotate" ? "POST" : "DELETE",
                  `/api/v1/games/${gameId}/join-link`,
                  change === "rotate" ? {} : undefined,
                ),
            ],
            { first: linkFirst ? "link" : "join" },
          );
          const [joining, changing] = answers;
          expect(changing?.status).toBe(change === "rotate" ? 200 : 204);
          const players = await rows(gameId);
          if (linkFirst) {
            // The join was judged against the old link: its transition was refused, and the
            // retry found no link with that token.
            expect(joining?.status).toBe(404);
            expect(stale).toBe(1);
            expect(players.some((row) => row.userId === b.id)).toBe(false);
            await consistent(gameId, 0);
          } else {
            expect(joining?.status).toBe(200);
            expect(stale).toBe(0);
            expect(rowOf(players, b)).toMatchObject({ state: "joined", joinedVia: "join_link" });
            await consistent(gameId, 1);
          }
          clock += 1;
        }
      },
    );

    it("accept against remove of the same invitation: exactly one happens", async () => {
      for (let round = 0; round < 4; round++) {
        const b = await player();
        const c = await player();
        const { creator, gameId } = await lobby(3, [b, c]);
        const before = await rows(gameId);
        const removeWins = round % 2 === 0;
        const winner = oneWinner(
          await races.race(
            [
              () =>
                send(creator, "POST", `/api/v1/games/${gameId}/remove-seat`, {
                  expectedVersion: 0,
                  playerId: rowOf(before, b).id,
                }),
              () => send(b, "POST", `/api/v1/games/${gameId}/accept`, { expectedVersion: 0 }),
            ],
            {
              hold: (writes) =>
                (writes.updatePlayers ?? []).some((update) =>
                  removeWins ? update.set.state === "joined" : update.set.state === "removed",
                ),
            },
          ),
        );
        expect(winner).toBe(removeWins ? 0 : 1);
        const { game: stored, players } = await consistent(gameId, 1);
        expect(stored?.status).toBe("lobby");
        expect(rowOf(players, b).state).toBe(removeWins ? "removed" : "joined");
        clock += 1;
      }
    });

    /**
     * The household guard (03 §5.2, 06 §9.7 rule 4): an accept or a Start in a game with a child
     * carries, in its own batch, the requirement that no block lies between the sides of any pair
     * among the joined members and the actor. The block is written after the accept or Start has
     * read the blocks and before it writes, so the accept or Start judged the lobby without it and
     * its version still matches: only the guard can refuse it, `409 STALE_GAME`, and nothing of it
     * is written. The block goes straight to the repository: until household links (A35), the
     * blocks route refuses a block within one household, so these model the blocks that links
     * will make possible. The retry then sees the pair as refused and applies rule 4 and 5.
     */
    type House = Awaited<ReturnType<typeof household>>;
    const blockRace = async (spec: {
      readonly lobbyOf: (house: House) => Promise<{ gameId: string; version: number }>;
      readonly move: (house: House, gameId: string, version: number) => Promise<Answer>;
      readonly block: (house: House) => readonly [Player, Player];
      readonly retried: number;
      readonly effect: (house: House) => { readonly out: Player; readonly state: string };
    }) => {
      for (let round = 0; round < 3; round++) {
        const house = await household();
        const { gameId, version } = await spec.lobbyOf(house);
        const [blocker, blocked] = spec.block(house);
        const before = await rows(gameId);
        const { answers, stale } = await races.race(
          [
            () => spec.move(house, gameId, version),
            async (): Promise<Answer> => {
              await repos.users.block(blocker.id, blocked.id, clock);
              return { status: 204, body: null };
            },
          ],
          { blockBetween: true },
        );
        expect([answers[0]?.status, answers[0]?.body?.error?.code]).toEqual([409, "STALE_GAME"]);
        expect(stale).toBeGreaterThanOrEqual(1);
        // Nothing of the refused transition was written.
        expect((await repos.games.get(gameId))?.status).toBe("lobby");
        expect((await rows(gameId)).map((row) => row.state)).toEqual(
          before.map((row) => row.state),
        );
        // The retry judges the pair refused, as a block with the child as blocker (rule 5).
        const retry = await spec.move(house, gameId, version);
        expect(retry.status, JSON.stringify(retry.body)).toBe(spec.retried);
        const stored = await repos.games.get(gameId);
        expect(stored?.status).not.toBe("active");
        const { out, state } = spec.effect(house);
        expect(rowOf(await rows(gameId), out).state).toBe(state);
        await consistent(gameId, stored?.version ?? -1);
        clock += 1;
      }
    };

    it("a sibling's accept against a block between its adult and the child who invited it: the guard refuses it (A36)", async () => {
      // The adult is on both children's sides, so the block ends their pair (06 §9.6).
      await blockRace({
        lobbyOf: async ({ child, sibling }) => {
          const created = await send(child, "POST", "/api/v1/games", {
            gameType: game.type,
            seats: 2,
            invitees: [{ userId: sibling.id }],
          });
          expect(created.status, JSON.stringify(created.body)).toBe(201);
          // Never an add (06 §9.7 rule 3): the sibling holds an invitation.
          expect(created.body?.game?.status).toBe("lobby");
          return { gameId: created.body?.game?.id ?? "", version: 0 };
        },
        move: ({ sibling }, gameId, version) =>
          send(sibling, "POST", `/api/v1/games/${gameId}/accept`, { expectedVersion: version }),
        block: ({ adult, child }) => [adult, child],
        // Rule 4: the accept that finds the pair refused is the accepter's Decline.
        retried: 404,
        effect: ({ sibling }) => ({ out: sibling, state: "declined" }),
      });
    });

    it("an adult's Start against a block between them and the child: the guard refuses it (A36)", async () => {
      await blockRace({
        lobbyOf: async ({ adult, child }) => {
          const created = await send(adult, "POST", "/api/v1/games", {
            gameType: game.type,
            seats: 3,
            invitees: [{ userId: child.id }],
          });
          expect(created.status, JSON.stringify(created.body)).toBe(201);
          const gameId = created.body?.game?.id ?? "";
          const accepted = await send(child, "POST", `/api/v1/games/${gameId}/accept`, {
            expectedVersion: 0,
          });
          expect(accepted.status).toBe(200);
          return { gameId, version: accepted.body?.game?.version ?? -1 };
        },
        move: ({ adult }, gameId, version) =>
          send(adult, "POST", `/api/v1/games/${gameId}/start`, { expectedVersion: version }),
        block: ({ adult, child }) => [adult, child],
        // The Start writes the block's effect, then answers stale: the child, the blocker, who
        // didn't create the lobby, gives up its seat.
        retried: 409,
        effect: ({ child }) => ({ out: child, state: "declined" }),
      });
    });

    it("a third player's starting accept against a block between two already joined: the guard covers their pair (A36-P-2)", async () => {
      // The child's lobby of three: the sibling has joined, and the adult's accept fills the last
      // seat and starts the game. The block is between the two children, not the accepter.
      await blockRace({
        lobbyOf: async ({ adult, child, sibling }) => {
          const created = await send(child, "POST", "/api/v1/games", {
            gameType: game.type,
            seats: 3,
            invitees: [{ userId: adult.id }, { userId: sibling.id }],
          });
          expect(created.status, JSON.stringify(created.body)).toBe(201);
          const gameId = created.body?.game?.id ?? "";
          const accepted = await send(sibling, "POST", `/api/v1/games/${gameId}/accept`, {
            expectedVersion: 0,
          });
          expect(accepted.status).toBe(200);
          return { gameId, version: accepted.body?.game?.version ?? -1 };
        },
        move: ({ adult }, gameId, version) =>
          send(adult, "POST", `/api/v1/games/${gameId}/accept`, { expectedVersion: version }),
        block: ({ child, sibling }) => [child, sibling],
        // Unwritten before (P-2), the game would have started with the two seated together. The
        // retry writes the block's effect and answers stale: the blocker is the child who
        // created the lobby, so the sibling's seat goes (rule 5).
        retried: 409,
        effect: ({ sibling }) => ({ out: sibling, state: "removed" }),
      });
    });
  });
}
