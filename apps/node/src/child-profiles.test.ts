/**
 * Child profiles' groundwork over HTTP (docs/spec/06-auth.md §9, alpha A32): the setting-off table
 * (§9.1), the adult confirmation and the new `Me` fields (§9.2, 05), what a child's session may
 * change (§9.5), its pause and suspension derived from its managing adult (§9.5, §9.11), its push
 * rule (§9.10) and how others see it (§9.7 rule 7). A32 creates no child through the API: every
 * child here is seeded through the repositories, with its session. The Child column itself is
 * walked route by route in tests/contract (child-routes.test.ts).
 */
import { type Env, normaliseAddress, toBase64Url } from "@your-move/server";
import { createSession, testClientKeys } from "@your-move/server/testing";
import { afterEach, describe, expect, it } from "vitest";

import { call, gameHarness, type Player, signUp } from "./games-support.js";
import { createHarness, DAY, type Harness, PROD_ENV, T0 } from "./test-harness.js";

const ON = { ...PROD_ENV, CHILD_PROFILES: "true" };

let h: Harness;
afterEach(() => {
  h.close();
});

/** What an adult's row says about them, for the pause table (06 §9.5). */
interface AdultState {
  readonly onboardedAt?: number | null;
  readonly ageAttestedMinAge?: number | null;
  readonly adultAttestedAge?: number | null;
  readonly suspendedAt?: number | null;
  readonly deletionRequestedAt?: number | null;
}

/** An adult seeded through the repositories: onboarded at `MIN_AGE` 13 and adult-confirmed at 18. */
async function seedAdult(state: AdultState = {}): Promise<string> {
  const id = crypto.randomUUID();
  const email = normaliseAddress(`${id}@example.org`);
  if (email === null) throw new Error("not an address");
  await h.platform.repos.users.create({
    id,
    email,
    displayName: "Sam",
    ageAttestedAt: T0,
    ageAttestedMinAge: state.ageAttestedMinAge === undefined ? 13 : state.ageAttestedMinAge,
    adultAttestedAt: T0,
    adultAttestedAge: state.adultAttestedAge === undefined ? 18 : state.adultAttestedAge,
    onboardedAt: state.onboardedAt === undefined ? T0 : state.onboardedAt,
    suspendedAt: state.suspendedAt ?? null,
    deletionRequestedAt: state.deletionRequestedAt ?? null,
    createdAt: T0,
    updatedAt: T0,
  });
  return id;
}

/** A child profile of `adultId` with a signed-in device, as A33's creation and A34's pairing will. */
async function seedChild(adultId: string, settings: Record<string, unknown> = {}): Promise<Player> {
  const id = crypto.randomUUID();
  await h.platform.repos.users.create({
    id,
    kind: "child",
    ownerUserId: adultId,
    displayName: "Leo",
    settings: JSON.stringify(settings),
    childConsentAt: T0,
    childConsentVersion: "1",
    onboardedAt: T0,
    createdAt: T0,
    updatedAt: T0,
  });
  const token = await createSession(h.platform.repos, id, T0, undefined);
  return { id, email: "", name: "Leo", cookie: `__Host-sid=${token}` };
}

const get = (player: Player, path: string) => call<Record<string, unknown>>(h, player, "GET", path);
const patchMe = (player: Player, body: unknown) =>
  call<Record<string, unknown>>(h, player, "PATCH", "/api/v1/me", body);
const codeOf = (body: unknown) => (body as { error?: { code?: string } } | null)?.error?.code;

/** The adult's own `Player`, signed in through a session seeded like the child's. */
async function adultPlayer(id: string): Promise<Player> {
  const token = await createSession(h.platform.repos, id, T0, undefined);
  return { id, email: `${id}@example.org`, name: "Sam", cookie: `__Host-sid=${token}` };
}

describe("with CHILD_PROFILES off (the default, 06 §9.1)", () => {
  it.each([
    ["POST", "/api/v1/auth/pair"],
    ["GET", "/api/v1/players/household"],
    ["GET", "/api/v1/household/children"],
    ["POST", "/api/v1/household/children"],
    ["PATCH", "/api/v1/household/children/x"],
    ["DELETE", "/api/v1/household/children/x"],
    ["POST", "/api/v1/household/children/x/pairing-code"],
    ["GET", "/api/v1/household/children/x/devices"],
    ["DELETE", "/api/v1/household/children/x/devices"],
    ["DELETE", "/api/v1/household/children/x/devices/y"],
    ["GET", "/api/v1/household/children/x/games"],
    ["POST", "/api/v1/household/children/x/games/y/leave"],
    ["GET", "/api/v1/household/children/x/blocks"],
    ["POST", "/api/v1/household/children/x/blocks"],
    ["DELETE", "/api/v1/household/children/x/blocks/y"],
    ["GET", "/api/v1/household/links"],
    ["POST", "/api/v1/household/links"],
    ["PATCH", "/api/v1/household/links/y"],
    ["DELETE", "/api/v1/household/links/y"],
    ["DELETE", "/api/v1/household/links/requests/x"],
    ["POST", "/api/v1/household/links/requests/x/approve"],
    ["POST", "/api/v1/household/links/requests/x/decline"],
  ])("%s %s is the unregistered 404, signed in or not", async (method, path) => {
    h = createHarness();
    const adult = await signUp(h, "Sam");
    for (const cookie of [adult.cookie, null]) {
      const response = await h.request(method, path, method === "GET" ? undefined : {}, {
        cookie,
      });
      expect(response.status).toBe(404);
      expect(codeOf(await response.json())).toBe("NOT_FOUND");
    }
  });

  it("refuses adultAttested, and leaves childProfiles and adultAttested out", async () => {
    h = createHarness();
    const adult = await signUp(h, "Sam");
    const refused = await patchMe(adult, { adultAttested: true });
    expect([refused.status, codeOf(refused.body)]).toEqual([400, "BAD_REQUEST"]);
    // As for any unknown field (A32-P-8): the same answer.
    const unknown = await patchMe(adult, { somethingElse: true });
    expect(refused.body).toEqual(unknown.body);
    expect(h.query("SELECT adult_attested_at FROM users WHERE id = ?", adult.id)).toEqual([
      { adult_attested_at: null },
    ]);
    const config = (await (await h.request("GET", "/api/v1/config")).json()) as object;
    expect(config).not.toHaveProperty("childProfiles");
    const me = await get(adult, "/api/v1/me");
    expect(me.body).not.toHaveProperty("adultAttested");
    expect(me.body).not.toHaveProperty("managesChildren");
    expect(me.body).not.toHaveProperty("adultName");
  });

  it("treats a child's session as none, and keeps it and the profile", async () => {
    h = createHarness();
    const adultId = await seedAdult();
    const leo = await seedChild(adultId);
    for (const [method, path] of [
      ["GET", "/api/v1/me"],
      ["GET", "/api/v1/games"],
      ["PATCH", "/api/v1/me"],
      ["POST", "/api/v1/auth/logout"],
    ] as const) {
      const response = await h.request(method, path, method === "GET" ? undefined : {}, {
        cookie: leo.cookie,
      });
      expect([response.status, codeOf(await response.json())]).toEqual([401, "UNAUTHENTICATED"]);
      // The cookie isn't cleared: the device stays paired for when the setting is back.
      expect(response.headers.get("Set-Cookie")).toBeNull();
    }
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", leo.id)).toEqual([
      { n: 1 },
    ]);
    expect(h.query("SELECT kind FROM users WHERE id = ?", leo.id)).toEqual([{ kind: "child" }]);
  });

  it("still tells a managing adult they manage a child (managesChildren)", async () => {
    h = createHarness();
    const adultId = await seedAdult();
    await seedChild(adultId);
    const me = await get(await adultPlayer(adultId), "/api/v1/me");
    expect(me.body).toMatchObject({ kind: "human", managesChildren: true });
    expect(me.body).not.toHaveProperty("adultAttested");
  });
});

describe("a refused request isn't use of the session (06 §9.1, A32-P-3, A32-S-1)", () => {
  it.each<[string, Env, AdultState, number]>([
    ["the setting is off", PROD_ENV, {}, 401],
    ["its adult is suspended", ON, { suspendedAt: T0 }, 403],
    ["nothing stops it", ON, {}, 200],
  ])(
    "a child's session moves on only when it is let through: %s",
    async (_when, env, state, status) => {
      h = createHarness(env);
      const leo = await seedChild(await seedAdult(state));
      // Long past the hourly refresh.
      h.advance(DAY);
      const response = await get(leo, "/api/v1/me");
      expect(response.status).toBe(status);
      await h.drain();
      expect(h.query("SELECT last_seen_at FROM sessions WHERE user_id = ?", leo.id)).toEqual([
        { last_seen_at: status === 200 ? T0 + DAY : T0 },
      ]);
    },
  );
});

describe("the adult confirmation (06 §9.2)", () => {
  it("is offered in the config with ADULT_AGE, default 18", async () => {
    h = createHarness(ON);
    const config = (await (await h.request("GET", "/api/v1/config")).json()) as object;
    expect(config).toHaveProperty("childProfiles", { adultAge: 18 });
    h.close();
    h = createHarness({ ...ON, ADULT_AGE: "21" });
    const raised = (await (await h.request("GET", "/api/v1/config")).json()) as object;
    expect(raised).toHaveProperty("childProfiles", { adultAge: 21 });
  });

  it("is recorded with the ADULT_AGE in force, once, by an onboarded account", async () => {
    h = createHarness(ON);
    const sam = await signUp(h, "Sam");
    expect((await get(sam, "/api/v1/me")).body).toMatchObject({ adultAttested: false });
    h.advance(DAY);
    const confirmed = await patchMe(sam, { adultAttested: true });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ adultAttested: true });
    const stored = h.query(
      "SELECT adult_attested_at, adult_attested_age FROM users WHERE id = ?",
      sam.id,
    );
    expect(stored).toEqual([{ adult_attested_at: T0 + DAY, adult_attested_age: 18 }]);
    // Already confirmed for the current ADULT_AGE: nothing changes.
    h.advance(DAY);
    expect((await patchMe(sam, { adultAttested: true })).status).toBe(200);
    expect(
      h.query("SELECT adult_attested_at, adult_attested_age FROM users WHERE id = ?", sam.id),
    ).toEqual(stored);
  });

  it("needs onboarding done as the request leaves it", async () => {
    h = createHarness(ON);
    const fresh = await signUp(h, null);
    const early = await patchMe(fresh, { adultAttested: true });
    expect([early.status, codeOf(early.body)]).toEqual([403, "ONBOARDING_REQUIRED"]);
    expect(await patchMe(fresh, { displayName: "Kim", adultAttested: true })).toMatchObject({
      status: 403,
    });
    const together = await patchMe(fresh, {
      displayName: "Kim",
      ageAttested: true,
      adultAttested: true,
    });
    expect(together.status).toBe(200);
    expect(together.body).toMatchObject({ needsOnboarding: false, adultAttested: true });
  });

  it("asks again after ADULT_AGE rises above the stored value", async () => {
    h = createHarness({ ...ON, ADULT_AGE: "21" });
    const adult = await adultPlayer(await seedAdult({ adultAttestedAge: 18 }));
    expect((await get(adult, "/api/v1/me")).body).toMatchObject({ adultAttested: false });
    expect((await patchMe(adult, { adultAttested: true })).body).toMatchObject({
      adultAttested: true,
    });
    expect(h.query("SELECT adult_attested_age FROM users WHERE id = ?", adult.id)).toEqual([
      { adult_attested_age: 21 },
    ]);
  });
});

describe("a child's session (06 §9.5)", () => {
  it("reads its own account: no address, fixed settings, its adult's name", async () => {
    h = createHarness(ON);
    const adultId = await seedAdult();
    const leo = await seedChild(adultId, { whoCanAddMe: "anyone", emailNudges: true });
    const me = await get(leo, "/api/v1/me");
    expect(me.status).toBe(200);
    expect(me.body).toEqual({
      id: leo.id,
      kind: "child",
      email: null,
      displayName: "Leo",
      // Notifications only as its adult sets them (alpha A34): off unless turned on.
      settings: {
        whoCanAddMe: "nobody",
        emailNudges: false,
        theme: "system",
        notifications: false,
      },
      ageAttested: true,
      needsOnboarding: false,
      isAdmin: false,
      adultAttested: false,
      adultName: "Sam",
    });
    const adult = await get(await adultPlayer(adultId), "/api/v1/me");
    expect(adult.body).toMatchObject({ managesChildren: true, adultAttested: true });
    expect((adult.body["settings"] as Record<string, unknown>)["notifications"]).toBeUndefined();
    const allowed = await seedChild(adultId, { notifications: true });
    expect((await get(allowed, "/api/v1/me")).body).toMatchObject({
      settings: { notifications: true },
    });
  });

  it.each([
    ["a theme", { settings: { theme: "dark" } }, 200, undefined],
    ["nothing", {}, 200, undefined],
    ["a display name", { displayName: "Max" }, 403, "CHILD_NOT_ALLOWED"],
    ["email nudges", { settings: { emailNudges: false } }, 403, "CHILD_NOT_ALLOWED"],
    // Not accepted from anyone in the alpha yet (05, M4): the strict schema answers first.
    ["who can add it", { settings: { whoCanAddMe: "nobody" } }, 400, "BAD_REQUEST"],
    [
      "a theme and a name",
      { settings: { theme: "dark" }, displayName: "Max" },
      403,
      "CHILD_NOT_ALLOWED",
    ],
    ["an age confirmation", { ageAttested: true }, 403, "CHILD_NOT_ALLOWED"],
    ["an adult confirmation", { adultAttested: true }, 403, "CHILD_NOT_ALLOWED"],
    ["an unknown field", { nickname: "Max" }, 400, "BAD_REQUEST"],
    ["an unknown field beside a theme", { settings: { theme: "dark" }, x: 1 }, 400, "BAD_REQUEST"],
    ["an unknown setting", { settings: { notifications: true } }, 400, "BAD_REQUEST"],
  ])("changes only its theme: %s", async (_what, body, status, code) => {
    h = createHarness(ON);
    const leo = await seedChild(await seedAdult());
    const before = h.query("SELECT * FROM users WHERE id = ?", leo.id);
    const result = await patchMe(leo, body);
    expect([result.status, codeOf(result.body)]).toEqual([status, code]);
    const after = h.query("SELECT display_name, settings FROM users WHERE id = ?", leo.id);
    if (status === 200 && "settings" in body) {
      expect(after).toEqual([{ display_name: "Leo", settings: JSON.stringify({ theme: "dark" }) }]);
      expect(result.body).toMatchObject({ settings: { theme: "dark" } });
    } else {
      expect(h.query("SELECT * FROM users WHERE id = ?", leo.id)).toEqual(before);
    }
  });

  it.each([
    ["is off", {}, 403],
    ["is on", { notifications: true }, 204],
  ])(
    "subscribes a device to pushes only while its notifications setting %s (06 §9.10)",
    async (_when, settings, status) => {
      h = createHarness(ON);
      const leo = await seedChild(await seedAdult(), settings);
      const keys = await testClientKeys();
      const result = await call(h, leo, "POST", "/api/v1/push/subscriptions", {
        endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
        keys: { p256dh: toBase64Url(keys.publicKey), auth: toBase64Url(keys.auth) },
      });
      expect([result.status, codeOf(result.body)]).toEqual([
        status,
        status === 403 ? "CHILD_NOT_ALLOWED" : undefined,
      ]);
      expect(
        h.query("SELECT count(*) AS n FROM push_subscriptions WHERE user_id = ?", leo.id),
      ).toEqual([{ n: status === 204 ? 1 : 0 }]);
      // Removing one is always allowed.
      const removed = await call(h, leo, "DELETE", "/api/v1/push/subscriptions", {
        endpoint: "https://fcm.googleapis.com/fcm/send/x",
      });
      expect(removed.status).toBe(204);
    },
  );
});

describe("a child paused or suspended with its adult (06 §9.5, §9.11)", () => {
  it.each<[string, AdultState, Record<string, string>]>([
    ["the adult is onboarded and adult-confirmed", {}, {}],
    ["the adult never finished onboarding", { onboardedAt: null }, {}],
    ["the adult is re-prompted after a MIN_AGE rise", {}, { MIN_AGE: "16" }],
    ["the adult never confirmed being an adult", { adultAttestedAge: null }, {}],
    ["ADULT_AGE rose above the adult's confirmation", {}, { ADULT_AGE: "21" }],
    ["the adult asked for their account's deletion", { deletionRequestedAt: T0 }, {}],
  ])("pauses the child exactly when it should: %s", async (what, state, env) => {
    h = createHarness({ ...ON, ...env });
    const leo = await seedChild(await seedAdult(state));
    const paused = what !== "the adult is onboarded and adult-confirmed";
    const me = await get(leo, "/api/v1/me");
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    // Paused or not, a child has no age to confirm (05 `GET /api/v1/me`, review A32-P-1).
    expect(me.body).toMatchObject({ needsOnboarding: paused, ageAttested: true });
    // A gated endpoint (06 §5): accepting an invitation. The gate comes before the game is looked
    // up, so an unpaused child gets the 404 of a game it isn't in.
    const accept = await call(h, leo, "POST", `/api/v1/games/${crypto.randomUUID()}/accept`, {
      expectedVersion: 1,
    });
    expect([accept.status, codeOf(accept.body)]).toEqual(
      paused ? [403, "ONBOARDING_REQUIRED"] : [404, "NOT_FOUND"],
    );
    const list = await get(leo, "/api/v1/games");
    expect([list.status, codeOf(list.body)]).toEqual(
      paused ? [403, "ONBOARDING_REQUIRED"] : [200, undefined],
    );
    // The open endpoints stay open (06 §5).
    expect((await get(leo, "/api/v1/catalog")).status).toBe(200);
  });

  it("suspends the child with its adult, and lifts it with them", async () => {
    h = createHarness(ON);
    const adultId = await seedAdult();
    const leo = await seedChild(adultId);
    h.exec("UPDATE users SET suspended_at = ? WHERE id = ?", T0, adultId);
    for (const path of ["/api/v1/me", "/api/v1/games"]) {
      const result = await get(leo, path);
      expect([result.status, codeOf(result.body)]).toEqual([403, "SUSPENDED"]);
    }
    // Derived: nothing is written on the child's row.
    expect(h.query("SELECT suspended_at FROM users WHERE id = ?", leo.id)).toEqual([
      { suspended_at: null },
    ]);
    h.exec("UPDATE users SET suspended_at = NULL WHERE id = ?", adultId);
    expect((await get(leo, "/api/v1/me")).status).toBe(200);
  });

  it("suspends a child by its own row whatever its adult's state", async () => {
    h = createHarness(ON);
    const leo = await seedChild(await seedAdult());
    h.exec("UPDATE users SET suspended_at = ? WHERE id = ?", T0, leo.id);
    const result = await get(leo, "/api/v1/me");
    expect([result.status, codeOf(result.body)]).toEqual([403, "SUSPENDED"]);
  });
});

describe("how other players see a child (06 §9.7 rule 7)", () => {
  it("shows a child in a game as a person, with no marker", async () => {
    h = gameHarness(ON);
    const sam = await signUp(h, "Sam");
    const leo = await seedChild(sam.id);
    const gameId = crypto.randomUUID();
    await h.platform.repos.games.create(
      {
        id: gameId,
        gameType: "example",
        gameVersion: 1,
        options: "{}",
        status: "lobby",
        createdBy: sam.id,
        seats: 2,
        turnTimeoutDays: 3,
        seatOrder: "join",
        aiAssistance: "off",
        lastActionAt: T0,
        createdAt: T0,
        updatedAt: T0,
      },
      [
        {
          id: crypto.randomUUID(),
          userId: sam.id,
          state: "joined",
          joinedVia: "creator",
          joinedAt: T0,
        },
        {
          id: crypto.randomUUID(),
          userId: leo.id,
          state: "joined",
          joinedVia: "invitation",
          joinedAt: T0,
        },
      ],
    );
    for (const viewer of [sam, leo]) {
      const game = await get(viewer, `/api/v1/games/${gameId}`);
      expect(game.status, JSON.stringify(game.body)).toBe(200);
      const players = (game.body as { game: { players: { userId: string; kind: string }[] } }).game
        .players;
      expect(players.find((player) => player.userId === leo.id)?.kind).toBe("human");
    }
  });
});
