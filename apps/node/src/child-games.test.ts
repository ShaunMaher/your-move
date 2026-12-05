/**
 * Games with a child, own household first (docs/spec/06-auth.md §9.6–§9.10, 05, 03 §5.2, alpha
 * A36), end to end on the real app and a real SQLite database: creation's three steps and
 * `CHILD_RESTRICTED`, picks always invitations, the rematch that never auto-joins, no join link,
 * the accept and Start backstops, a block's lobby effects, no past opponents, the rules with the
 * setting turned off, a child's pushes, the emails that name no one, the managing adult's view of
 * the child's games, the household picks and the catalog flag. 04 invariant 8 is checked after
 * every scenario. Children are seeded through the repositories, as A33's creation and A34's
 * pairing leave them; the transition races are in the race suite (`race-contract.ts`).
 */
import { type CapturedEmail, type Repositories, toBase64Url } from "@your-move/server";
import {
  childInvariantViolations,
  createSession,
  decryptPushMessage,
  testClientKeys,
  type TestClientKeys,
} from "@your-move/server/testing";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { installedGames } from "../../../generated/server-registry.js";
import {
  call,
  createGame,
  type ErrorBody,
  gameHarness,
  getGame,
  type GameResponse,
  playExampleToEnd,
  type Player,
  signUp,
  transition,
} from "./games-support.js";
import { DAY, type Harness, HOUR } from "./test-harness.js";

/** The installed games, with `example` (no strings at all, `freeText: false`) marked here too. */
const MARKED = installedGames.map((game) =>
  game.manifest.type === "example" ? { ...game, childProfiles: true } : game,
);

let vapid: Record<string, string>;
beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  vapid = {
    VAPID_PUBLIC_KEY: toBase64Url(
      new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    ),
    VAPID_PRIVATE_KEY: jwk.d ?? "",
    VAPID_SUBJECT: "mailto:ops@example.org",
  };
});

let h: Harness;
/** Every push request, by endpoint, in order. */
let sent: { readonly endpoint: string; readonly body: Uint8Array }[];

afterEach(async () => {
  // 04 invariant 8 holds after every scenario, whatever the setting (06 §9.1).
  expect(
    await childInvariantViolations((statement) => Promise.resolve(h.query(statement))),
  ).toEqual([]);
  h.close();
});

/** The app with child profiles on (unless `env` says otherwise) and push to a recording fetch. */
function harness(env: Record<string, string> = {}, calls?: string[]): void {
  sent = [];
  h = gameHarness(
    { CHILD_PROFILES: "true", ENABLED_GAMES: "words,example,paths", ...vapid, ...env },
    {
      games: MARKED,
      ...(calls === undefined ? {} : { wrapRepos: (repos) => recording(repos, calls) }),
      pushFetch: (input, init) => {
        sent.push({
          endpoint: typeof input === "string" ? input : "(not a string)",
          body: init?.body as Uint8Array,
        });
        return Promise.resolve(new Response(null, { status: 201 }));
      },
    },
  );
}

/** The users repository, each call's name and the size of its id list recorded. */
function recording(repos: Repositories, calls: string[]): Repositories {
  const users = new Proxy(repos.users, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const first = args[0];
        calls.push(`${String(key)}${Array.isArray(first) ? `(${String(first.length)})` : ""}`);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { ...repos, users };
}

/** As a restart with `CHILD_PROFILES` off would leave the app (06 §9.1): the data stays. */
function settingOff(): void {
  (h.platform.config as { childProfiles: unknown }).childProfiles = null;
}

const now = (): number => h.platform.now().getTime();

/** An onboarded adult who has confirmed they are an adult (06 §9.2). */
async function adult(name = "Sam"): Promise<Player> {
  const player = await signUp(h, name);
  h.exec(
    "UPDATE users SET adult_attested_at = ?, adult_attested_age = 18 WHERE id = ?",
    now(),
    player.id,
  );
  return player;
}

/** A child profile of `managedBy` with a signed-in device (06 §9.3, §9.4). */
async function childOf(
  managedBy: Player,
  name = "Leo",
  settings: Record<string, unknown> = {},
): Promise<Player> {
  const id = crypto.randomUUID();
  await h.platform.repos.users.create({
    id,
    kind: "child",
    ownerUserId: managedBy.id,
    displayName: name,
    settings: JSON.stringify(settings),
    childConsentAt: now(),
    childConsentVersion: "1",
    onboardedAt: now(),
    createdAt: now(),
    updatedAt: now(),
  });
  const token = await createSession(h.platform.repos, id, now(), undefined);
  return { id, email: "", name, cookie: `__Host-sid=${token}` };
}

const codeOf = (body: unknown) => (body as ErrorBody | null)?.error.code;
const detailOf = (body: unknown) => (body as ErrorBody | null)?.error.detail;

const create = (creator: Player, body: Record<string, unknown>) =>
  call<GameResponse & ErrorBody>(h, creator, "POST", "/api/v1/games", {
    gameType: "example",
    ...body,
  });

const picks = (...players: Player[]) => players.map((player) => ({ userId: player.id }));

/** The stored rows of a game, by user. */
function rowsOf(gameId: string): Record<string, { state: string; joinedVia: unknown }> {
  return Object.fromEntries(
    h
      .query("SELECT user_id, state, joined_via FROM game_players WHERE game_id = ?", gameId)
      .map((row) => [
        String(row["user_id"]),
        { state: String(row["state"]), joinedVia: row["joined_via"] },
      ]),
  );
}

/** A two-seat example game of `a` and `b`, started: `a` creates, `b` accepts. */
async function active(a: Player, b: Player): Promise<string> {
  const game = await createGame(h, a, { gameType: "example", invitees: picks(b) });
  const accepted = await transition(h, b, game.id, "accept");
  expect(accepted.body.game.status).toBe("active");
  return game.id;
}

describe("creating a game with a child (06 §9.7 rule 1, 05 POST /api/v1/games)", () => {
  it("lets an adult pick their own child, and a child pick its adult and a sibling: always invitations", async () => {
    harness();
    const sam = await adult();
    const [leo, mia] = [await childOf(sam, "Leo"), await childOf(sam, "Mia")];
    // One pick, which for a past opponent would be added at once: here an invitation.
    const own = await createGame(h, sam, { gameType: "paths", invitees: picks(leo) });
    expect(own.status).toBe("lobby");
    expect(rowsOf(own.id)[leo.id]).toEqual({ state: "invited", joinedVia: null });
    const listed = await call<{ games: { id: string }[] }>(
      h,
      leo,
      "GET",
      "/api/v1/games?invitations=true",
    );
    expect(listed.body.games.map((game) => game.id)).toContain(own.id);
    // A child creates: its adult and a sibling, both invited.
    const theirs = await createGame(h, leo, {
      gameType: "example",
      seats: 3,
      invitees: picks(sam, mia),
    });
    expect(rowsOf(theirs.id)).toMatchObject({
      [sam.id]: { state: "invited" },
      [mia.id]: { state: "invited" },
    });
  });

  it("refuses at step 1 a pick the creator may not pick: INVALID_INVITEES, whatever else is wrong", async () => {
    harness();
    const [sam, kim] = [await adult("Sam"), await adult("Kim")];
    const leo = await childOf(sam);
    const kids = await childOf(kim, "Ana");
    // Another household's child, and a stranger adult with a child in the request.
    expect(codeOf((await create(sam, { invitees: picks(kids) })).body)).toBe("INVALID_INVITEES");
    expect(codeOf((await create(sam, { seats: 3, invitees: picks(leo, kim) })).body)).toBe(
      "INVALID_INVITEES",
    );
    // A child picks no one outside its household, a past opponent of its adult included.
    await h.platform.repos.users.addPastOpponents(sam.id, kim.id, now());
    expect(codeOf((await create(leo, { invitees: picks(kim) })).body)).toBe("INVALID_INVITEES");
    // Step 1 comes first: with a game type that can't seat a child too, still INVALID_INVITEES.
    expect(codeOf((await create(sam, { gameType: "words", invitees: picks(kids) })).body)).toBe(
      "INVALID_INVITEES",
    );
    // An adult pick that is the creator's past opponent passes step 1 (then step 3, below).
    expect(h.query("SELECT id FROM games WHERE created_by IN (?, ?)", sam.id, leo.id)).toEqual([]);
  });

  it("refuses at step 2 what a game with a child can't have, in 05's detail order", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const everything = {
      gameType: "paths",
      seats: 3,
      invitees: [...picks(leo), { email: "someone@example.org" }],
      joinLink: true,
      aiAssistance: "allowed",
    };
    const refused = async (body: Record<string, unknown>) => {
      const answer = await create(sam, body);
      expect(answer.status).toBe(400);
      expect(codeOf(answer.body)).toBe("CHILD_RESTRICTED");
      return detailOf(answer.body);
    };
    // Words seats two, so its request has room for the child alone.
    expect(
      await refused({ ...everything, gameType: "words", seats: 2, invitees: picks(leo) }),
    ).toBe("gameType");
    expect(await refused(everything)).toBe("emailInvitees");
    expect(await refused({ ...everything, invitees: picks(leo) })).toBe("joinLink");
    expect(await refused({ ...everything, invitees: picks(leo), joinLink: false })).toBe(
      "aiAssistance",
    );
    // The child as creator: the same rules.
    expect(codeOf((await create(leo, { gameType: "words", invitees: picks(sam) })).body)).toBe(
      "CHILD_RESTRICTED",
    );
    expect(h.query("SELECT count(*) AS n FROM games")).toEqual([{ n: 0 }]);
  });

  it("judges the invitees among themselves only at step 3, after CHILD_RESTRICTED", async () => {
    harness();
    const [sam, kim] = [await adult("Sam"), await adult("Kim")];
    const leo = await childOf(sam);
    await h.platform.repos.users.addPastOpponents(sam.id, kim.id, now());
    // Each pick is one Sam may pick, but Leo and Kim aren't allowed together (06 §9.6).
    const both = { seats: 3, invitees: picks(leo, kim) };
    const step3 = await create(sam, both);
    expect([step3.status, codeOf(step3.body), detailOf(step3.body)]).toEqual([
      400,
      "INVALID_INVITEES",
      undefined,
    ]);
    // With a step-2 refusal too, the step-2 answer: nothing about the invitees' ties.
    expect(codeOf((await create(sam, { ...both, aiAssistance: "allowed" })).body)).toBe(
      "CHILD_RESTRICTED",
    );
  });

  it("can't pick a child with the setting off: INVALID_INVITEES, like anyone who can't be picked", async () => {
    harness({ CHILD_PROFILES: "false" });
    const sam = await adult();
    const leo = await childOf(sam);
    expect(codeOf((await create(sam, { invitees: picks(leo) })).body)).toBe("INVALID_INVITEES");
  });

  it("starts a child creator's game when everyone has accepted, as any game (06 §9.7 rule 3)", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const game = await createGame(h, leo, { gameType: "example", invitees: picks(sam) });
    const accepted = await transition(h, sam, game.id, "accept");
    expect(accepted.body.game.status).toBe("active");
  });
});

describe("a game with a child afterwards (06 §9.7 rules 2–6)", () => {
  it("never gets a join link, with the setting on or off", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const game = await createGame(h, sam, { gameType: "example", seats: 3, invitees: picks(leo) });
    const link = () => call(h, sam, "POST", `/api/v1/games/${game.id}/join-link`, {});
    expect([(await link()).status, codeOf((await link()).body)]).toEqual([403, "NOT_ALLOWED"]);
    settingOff();
    expect(codeOf((await link()).body)).toBe("NOT_ALLOWED");
  });

  it("rematches by invitation, never the auto-join, of two players too", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const gameId = await active(sam, leo);
    await playExampleToEnd(h, gameId, [sam, leo]);
    const asked = await call<GameResponse>(h, sam, "POST", `/api/v1/games/${gameId}/rematch`, {});
    expect(asked.status).toBe(201);
    expect(asked.body.game.status).toBe("lobby");
    expect(rowsOf(asked.body.game.id)[leo.id]?.state).toBe("invited");
    // The child's own call answers with it and accepts its invitation (05 rematch).
    const followed = await call<GameResponse>(
      h,
      leo,
      "POST",
      `/api/v1/games/${gameId}/rematch`,
      {},
    );
    expect(followed.body.game.id).toBe(asked.body.game.id);
    expect(followed.body.game.status).toBe("active");
  });

  it("writes no past opponents for a child, lists none, and offers no add (rule 6, 04 invariant 8)", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const gameId = await active(sam, leo);
    await playExampleToEnd(h, gameId, [sam, leo]);
    expect(h.query("SELECT * FROM past_opponents WHERE user_id IN (?, ?)", sam.id, leo.id)).toEqual(
      [],
    );
    for (const player of [sam, leo]) {
      const recent = await call<{ players: unknown[] }>(h, player, "GET", "/api/v1/players/recent");
      expect(recent.body.players).toEqual([]);
      // Only join-link players are ever offered, and a game with a child has none (rule 6).
      expect((await getGame(h, player, gameId)).game.canAddPlayers ?? []).toEqual([]);
    }
  });

  it("writes no past opponents at a finish with the setting off either", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const gameId = await active(sam, leo);
    settingOff();
    expect((await transition(h, sam, gameId, "resign")).body.game.status).toBe("finished");
    expect(h.query("SELECT * FROM past_opponents WHERE user_id = ?", sam.id)).toEqual([]);
  });

  it("re-checks a lobby at Start, with the setting off too: a block not yet applied is written first", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const game = await createGame(h, sam, { gameType: "example", seats: 3, invitees: picks(leo) });
    expect((await transition(h, leo, game.id, "accept")).status).toBe(200);
    // A block whose lobby change never ran (its call's lobby budget ran out, 05 §Blocks).
    h.exec(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
      sam.id,
      leo.id,
      now(),
    );
    settingOff();
    const started = await transition(h, sam, game.id, "start");
    expect([started.status, codeOf(started.body)]).toEqual([409, "STALE_GAME"]);
    // The child counts as the blocker (rule 5) and didn't create the lobby: its seat goes.
    expect(rowsOf(game.id)[leo.id]?.state).toBe("declined");
  });

  it("answers an accept across a pair no longer allowed as the accepter's Decline (rule 4)", async () => {
    harness();
    const sam = await adult();
    const [leo, mia] = [await childOf(sam, "Leo"), await childOf(sam, "Mia")];
    const game = await createGame(h, leo, { gameType: "example", seats: 3, invitees: picks(mia) });
    // Sam blocked Leo elsewhere: Leo and Mia stop being allowed (Sam is on both sides).
    h.exec(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
      sam.id,
      leo.id,
      now(),
    );
    const accepted = await transition(h, mia, game.id, "accept");
    expect([accepted.status, codeOf(accepted.body)]).toEqual([404, "NOT_FOUND"]);
    expect(rowsOf(game.id)[mia.id]?.state).toBe("declined");
  });

  it("refuses a block within one household until A35 can undo it, and changes nothing (A36-P-4)", async () => {
    harness();
    const sam = await adult();
    const [leo, mia] = [await childOf(sam, "Leo"), await childOf(sam, "Mia")];
    // A lobby they all share, so each could otherwise block the others (05 §Blocks).
    const game = await createGame(h, leo, {
      gameType: "example",
      seats: 3,
      invitees: picks(sam, mia),
    });
    expect((await transition(h, sam, game.id, "accept")).status).toBe(200);
    expect((await transition(h, mia, game.id, "accept")).status).toBe(200);
    for (const [who, whom] of [
      [sam, leo],
      [leo, sam],
      [leo, mia],
      [mia, leo],
    ] as const) {
      const refused = await call(h, who, "POST", "/api/v1/blocks", { userId: whom.id });
      expect([refused.status, codeOf(refused.body)]).toEqual([403, "NOT_ALLOWED"]);
    }
    expect(
      h.query("SELECT * FROM blocks WHERE blocker_id IN (?, ?, ?)", sam.id, leo.id, mia.id),
    ).toEqual([]);
    // Full, so it started; no one's seat went.
    expect(Object.values(rowsOf(game.id)).map((row) => row.state)).toEqual([
      "playing",
      "playing",
      "playing",
    ]);
  });
});

describe("a child's pushes (06 §9.10, §9.1)", () => {
  interface Device {
    readonly endpoint: string;
    readonly keys: TestClientKeys;
  }

  async function device(player: Player): Promise<Device> {
    const of = {
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      keys: await testClientKeys(),
    };
    const subscribed = await call(h, player, "POST", "/api/v1/push/subscriptions", {
      endpoint: of.endpoint,
      keys: { p256dh: toBase64Url(of.keys.publicKey), auth: toBase64Url(of.keys.auth) },
    });
    expect(subscribed.status).toBe(204);
    return of;
  }

  async function received(of: Device): Promise<{ tag?: string }[]> {
    await h.drain();
    return Promise.all(
      sent
        .filter((push) => push.endpoint === of.endpoint)
        .map(
          async (push) =>
            JSON.parse(new TextDecoder().decode(await decryptPushMessage(push.body, of.keys))) as {
              tag?: string;
            },
        ),
    );
  }

  it("reach a child with notifications on: the generic invitation push, and game over", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam, "Leo", { notifications: true });
    const phone = await device(leo);
    const game = await createGame(h, sam, { gameType: "example", invitees: picks(leo) });
    expect((await received(phone)).map((push) => push.tag)).toEqual(["invitation"]);
    expect((await transition(h, leo, game.id, "accept")).status).toBe(200);
    expect((await transition(h, sam, game.id, "resign")).status).toBe(200);
    expect(await received(phone)).toHaveLength(2);
  });

  it("never reach a child while the setting is off, its subscription kept", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam, "Leo", { notifications: true });
    const phone = await device(leo);
    const game = await createGame(h, sam, { gameType: "example", invitees: picks(leo) });
    // The invitation's push went out while the setting was on.
    expect(await received(phone)).toHaveLength(1);
    sent = [];
    expect((await transition(h, leo, game.id, "accept")).status).toBe(200);
    const gameId = game.id;
    settingOff();
    expect((await transition(h, sam, gameId, "resign")).status).toBe(200);
    // Not even the game over a resign sends to the others (03 §7).
    expect(await received(phone)).toEqual([]);
    expect(
      h.query("SELECT count(*) AS n FROM push_subscriptions WHERE user_id = ?", leo.id),
    ).toEqual([{ n: 1 }]);
  });

  it("never reach a child whose notifications are off, whatever subscription is stored", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam, "Leo", { notifications: true });
    const phone = await device(leo);
    // Turned off behind the API's back: the push read itself still refuses it.
    h.exec("UPDATE users SET settings = '{}' WHERE id = ?", leo.id);
    await createGame(h, sam, { gameType: "example", invitees: picks(leo) });
    expect(await received(phone)).toEqual([]);
  });
});

describe("emails in a game with a child name no one (06 §9.10, 03 §7)", () => {
  async function nudgesOn(player: Player): Promise<void> {
    const answer = await call(h, player, "PATCH", "/api/v1/me", {
      settings: { emailNudges: true },
    });
    expect(answer.status).toBe(200);
  }

  const mentions = (email: CapturedEmail | undefined, ...names: string[]) =>
    names.filter((name) => `${email?.subject ?? ""}\n${email?.text ?? ""}`.includes(name));

  it("the invitation email: no inviter named", async () => {
    harness();
    const sam = await adult("Samantha");
    const leo = await childOf(sam, "Leonardo");
    await nudgesOn(sam);
    await createGame(h, leo, { gameType: "example", invitees: picks(sam) });
    await h.drain();
    const email = await h.lastEmail(sam.email);
    expect(email?.subject).toBe("You're invited to play Example on Family Games");
    expect(mentions(email, "Leonardo")).toEqual([]);
  });

  it("the turn nudge: no player named and no last move", async () => {
    harness();
    const sam = await adult("Samantha");
    const leo = await childOf(sam, "Leonardo");
    await nudgesOn(sam);
    await active(leo, sam);
    h.advance(DAY + HOUR);
    expect((await h.sweep()).nudges?.sent).toBe(1);
    const email = await h.lastEmail(sam.email);
    expect(email?.subject).toBe("It's your turn in Example on Family Games");
    expect(mentions(email, "Leonardo", "Last move")).toEqual([]);
  });
});

describe("the managing adult's view of a child's games (06 §9.9)", () => {
  interface ChildGames {
    readonly games: readonly {
      readonly id: string;
      readonly status: string;
      readonly players: readonly { userId?: string; displayName: string | null; state: string }[];
      readonly summary: { readonly headline: string };
    }[];
    readonly nextCursor: string | null;
  }

  const gamesOf = (viewer: Player, child: Player) =>
    call<ChildGames>(h, viewer, "GET", `/api/v1/household/children/${child.id}/games`);
  const takeOut = (viewer: Player, child: Player, gameId: string) =>
    call(h, viewer, "POST", `/api/v1/household/children/${child.id}/games/${gameId}/leave`, {});

  it("lists the child's games with the players as the child sees them and the public summary", async () => {
    harness();
    const [sam, kim] = [await adult("Sam"), await adult("Kim")];
    const leo = await childOf(sam);
    const lobby = await createGame(h, sam, { gameType: "paths", invitees: picks(leo) });
    const gameId = await active(sam, leo);
    const listed = await gamesOf(sam, leo);
    expect(listed.status).toBe(200);
    expect(listed.body.games.map((game) => game.id).sort()).toEqual([lobby.id, gameId].sort());
    const playing = listed.body.games.find((game) => game.id === gameId);
    expect(playing?.players.map((player) => player.displayName).sort()).toEqual(["Leo", "Sam"]);
    expect(playing?.summary.headline).toBeDefined();
    // Only the public summary: never the child's view, its seat or a final view.
    expect(JSON.stringify(listed.body)).not.toMatch(/"(view|yourSeat|hand|finalViews)"/u);
    // Ownership first: another adult, and a stranger's child, are the 404.
    expect((await gamesOf(kim, leo)).status).toBe(404);
    expect((await gamesOf(sam, await childOf(kim))).status).toBe(404);
  });

  it("takes the child out: a Decline, a Resign, and a Cancel for its own lobby", async () => {
    harness();
    const sam = await adult();
    const [leo, mia] = [await childOf(sam, "Leo"), await childOf(sam, "Mia")];
    const invitation = await createGame(h, sam, {
      gameType: "example",
      seats: 3,
      invitees: picks(leo),
    });
    expect((await takeOut(sam, leo, invitation.id)).status).toBe(204);
    expect(rowsOf(invitation.id)[leo.id]?.state).toBe("declined");
    // Nothing left to leave there: 409 WRONG_STATUS.
    expect(codeOf((await takeOut(sam, leo, invitation.id)).body)).toBe("WRONG_STATUS");
    const gameId = await active(sam, leo);
    expect((await takeOut(sam, leo, gameId)).status).toBe(204);
    // The child hadn't acted yet: its Decline gives the declined ending (02 §4).
    expect(h.query("SELECT status FROM games WHERE id = ?", gameId)).toEqual([
      { status: "declined" },
    ]);
    const own = await createGame(h, leo, { gameType: "example", invitees: picks(mia) });
    expect((await takeOut(sam, leo, own.id)).status).toBe(204);
    expect(h.query("SELECT status FROM games WHERE id = ?", own.id)).toEqual([
      { status: "cancelled" },
    ]);
    // A game the child isn't in, or another child's: 404.
    const other = await createGame(h, sam, { gameType: "example", invitees: picks(mia) });
    expect((await takeOut(sam, leo, other.id)).status).toBe(404);
    expect((await takeOut(sam, leo, crypto.randomUUID())).status).toBe(404);
  });

  it("is kept for a managing adult with the setting off, and is the 404 for anyone else", async () => {
    harness();
    const [sam, kim] = [await adult("Sam"), await adult("Kim")];
    const leo = await childOf(sam);
    const game = await createGame(h, sam, { gameType: "example", seats: 3, invitees: picks(leo) });
    settingOff();
    expect((await gamesOf(sam, leo)).body.games.map((listed) => listed.id)).toEqual([game.id]);
    expect((await takeOut(sam, leo, game.id)).status).toBe(204);
    expect((await gamesOf(kim, leo)).status).toBe(404);
    // A child's session counts as none (06 §9.1).
    expect((await call(h, leo, "GET", "/api/v1/games")).status).toBe(401);
  });

  it("is refused to a child's own session", async () => {
    harness();
    const sam = await adult();
    const leo = await childOf(sam);
    const answer = await gamesOf(leo, leo);
    expect([answer.status, codeOf(answer.body)]).toEqual([403, "CHILD_NOT_ALLOWED"]);
  });
});

describe("GET /api/v1/players/household (06 §9.6)", () => {
  interface Household {
    readonly players: readonly { userId: string; displayName: string; adultName?: string }[];
  }
  const household = (viewer: Player) =>
    call<Household>(h, viewer, "GET", "/api/v1/players/household");

  it("lists an adult's children, and a child's adult and siblings, each pickable", async () => {
    harness();
    const sam = await adult("Sam");
    const [leo, mia, ivy] = [
      await childOf(sam, "Leo"),
      await childOf(sam, "Mia"),
      await childOf(sam, "Ivy"),
    ];
    h.exec("UPDATE users SET suspended_at = ? WHERE id = ?", now(), ivy.id);
    expect((await household(sam)).body.players).toEqual(
      expect.arrayContaining([
        { userId: leo.id, displayName: "Leo", adultName: "Sam" },
        { userId: mia.id, displayName: "Mia", adultName: "Sam" },
      ]),
    );
    expect((await household(sam)).body.players).toHaveLength(2);
    expect((await household(leo)).body.players).toEqual(
      expect.arrayContaining([
        { userId: sam.id, displayName: "Sam" },
        { userId: mia.id, displayName: "Mia", adultName: "Sam" },
      ]),
    );
    expect((await household(leo)).body.players).toHaveLength(2);
    // Someone with no household: empty.
    expect((await household(await adult("Kim"))).body.players).toEqual([]);
  });

  it("leaves out a pair a block ends, and is the unregistered 404 with the setting off", async () => {
    harness();
    const sam = await adult("Sam");
    const [leo, mia] = [await childOf(sam, "Leo"), await childOf(sam, "Mia")];
    h.exec(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
      sam.id,
      mia.id,
      now(),
    );
    // Sam is on both children's sides, so Leo and Mia stop being allowed; Sam and Leo stay.
    expect((await household(leo)).body.players.map((player) => player.userId)).toEqual([sam.id]);
    settingOff();
    expect((await household(sam)).status).toBe(404);
  });
});

describe("the catalog's childProfiles flag (05, 02 §7.2)", () => {
  const flags = async (viewer: Player) =>
    Object.fromEntries(
      (
        await call<{ games: { type: string; childProfiles?: boolean }[] }>(
          h,
          viewer,
          "GET",
          "/api/v1/catalog",
        )
      ).body.games.map((game) => [game.type, game.childProfiles ?? false]),
    );

  it("marks the types that can seat a child, only with the setting on", async () => {
    harness();
    const sam = await adult();
    expect(await flags(sam)).toEqual({ words: false, example: true, paths: true });
    settingOff();
    expect(await flags(sam)).toEqual({ words: false, example: false, paths: false });
  });
});

describe("the work of a create request with a pick (06 §9.7 rule 2, A36-P-8)", () => {
  it("does the same reads whether the picked id is a child's, an adult's or no one's", async () => {
    const calls: string[] = [];
    harness({}, calls);
    const ada = await adult();
    const kim = await adult();
    const ana = await childOf(kim, "Ana");
    const seen: string[][] = [];
    for (const id of [ana.id, kim.id, crypto.randomUUID()]) {
      calls.length = 0;
      const refused = await call(h, ada, "POST", "/api/v1/games", {
        gameType: "example",
        invitees: [{ userId: id }],
      });
      expect([refused.status, codeOf(refused.body)]).toEqual([400, "INVALID_INVITEES"]);
      seen.push([...calls]);
      h.advance(60_000);
    }
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });
});
