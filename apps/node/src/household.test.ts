/**
 * Managing child profiles over HTTP (docs/spec/05-api.md §Households and child profiles, 06 §9.1–
 * §9.3, §9.11; alpha A33): the household step-up codes and their window, the gates per field with
 * ownership first, the consent and its renewal, the two caps, the settings, deleting a child with
 * its game steps (and an adult's children first), the deletion notice and its cap, and the reduced
 * routes with the setting off.
 */
import { createSession } from "@your-move/server/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  call,
  createGame,
  gameHarness,
  getGame,
  type Player,
  signUp,
  transition,
} from "./games-support.js";
import { codeOf, createHarness, DAY, type Harness, PROD_ENV, T0 } from "./test-harness.js";

const ON = { ...PROD_ENV, CHILD_PROFILES: "true" };
const MINUTE = 60_000;

let h: Harness;
afterEach(() => {
  h.close();
});

const errorOf = (body: unknown) => (body as { error?: { code?: string } } | null)?.error?.code;

interface ChildView {
  readonly id: string;
  readonly displayName: string;
  readonly settings: { readonly notifications: boolean; readonly theme: string };
  readonly consentRequired: boolean;
  readonly createdAt: number;
  readonly deviceCount: number;
}

/** An onboarded adult who has confirmed being an adult (06 §9.2). */
async function adult(name = "Sam"): Promise<Player> {
  const player = await signUp(h, name);
  const confirmed = await call(h, player, "PATCH", "/api/v1/me", { adultAttested: true });
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
  return player;
}

/** Asks for a household code and returns it from the email. */
async function stepUp(player: Player, purpose: string): Promise<string> {
  const response = await call(h, player, "POST", "/api/v1/me/step-up/otp", { purpose });
  expect(response.status, JSON.stringify(response.body)).toBe(202);
  return codeOf(await h.lastEmail(player.email));
}

const create = (player: Player, body: Record<string, unknown>) =>
  call<{ id: string; displayName: string }>(h, player, "POST", "/api/v1/household/children", {
    consent: true,
    ...body,
  });

const patch = (player: Player, id: string, body: Record<string, unknown>) =>
  call<ChildView>(h, player, "PATCH", `/api/v1/household/children/${id}`, body);

const remove = (player: Player, id: string) =>
  call(h, player, "DELETE", `/api/v1/household/children/${id}`);

async function list(player: Player): Promise<ChildView[]> {
  const response = await call<{ children: ChildView[] }>(
    h,
    player,
    "GET",
    "/api/v1/household/children",
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.children;
}

/** Creates a child with a fresh `child_create` code (which also opens the window). */
async function newChild(player: Player, displayName = "Leo"): Promise<string> {
  const created = await create(player, {
    displayName,
    stepUpCode: await stepUp(player, "child_create"),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

const events = (userId: string, type: string) =>
  h.query(
    "SELECT count(*) AS n FROM auth_events WHERE user_id = ? AND type = ?",
    userId,
    type,
  )[0]?.["n"];

describe("POST /api/v1/me/step-up/otp (06 §9.2)", () => {
  it("emails a code per purpose, naming the action and never a child", async () => {
    h = createHarness(ON);
    const sam = await adult();
    await newChild(sam, "Leo");
    for (const [purpose, subject] of [
      ["child_create", "Your code to add a child profile"],
      ["household", "Your code to change who your children can play with or renew your consent"],
      ["child_pair", "Your code to sign a child profile in on a device"],
    ] as const) {
      await stepUp(sam, purpose);
      const email = await h.lastEmail(sam.email);
      expect(email?.subject).toBe(subject);
      expect(email?.text).toContain(
        "This code also lets that device make other changes to your household for 10 minutes. Never read it out or send it to anyone.",
      );
      expect(email?.text).not.toContain("Leo");
      expect(email?.html).not.toContain("Leo");
    }
  });

  it("needs the setting on and an adult confirmation", async () => {
    h = createHarness();
    const off = await signUp(h, "Sam");
    const refused = await call(h, off, "POST", "/api/v1/me/step-up/otp", { purpose: "household" });
    expect([refused.status, errorOf(refused.body)]).toEqual([400, "BAD_REQUEST"]);
    h.close();
    h = createHarness(ON);
    const unconfirmed = await signUp(h, "Kim");
    const notAdult = await call(h, unconfirmed, "POST", "/api/v1/me/step-up/otp", {
      purpose: "child_create",
    });
    expect([notAdult.status, errorOf(notAdult.body)]).toEqual([403, "ADULT_CONFIRMATION_REQUIRED"]);
    const unknown = await call(h, unconfirmed, "POST", "/api/v1/me/step-up/otp", {
      purpose: "signin",
    });
    expect(unknown.status).toBe(400);
  });

  it("shares the step-up limits: 5 an hour", async () => {
    h = createHarness(ON);
    const sam = await adult();
    for (let i = 0; i < 5; i++) await stepUp(sam, "household");
    const sixth = await call(h, sam, "POST", "/api/v1/me/step-up/otp", { purpose: "household" });
    expect([sixth.status, errorOf(sixth.body)]).toEqual([429, "RATE_LIMITED"]);
  });
});

describe("POST /api/v1/household/children (06 §9.3)", () => {
  it("creates a child with the code, stores the consent and opens the 10-minute window", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const refused = await create(sam, { displayName: "Leo" });
    expect([refused.status, errorOf(refused.body)]).toEqual([403, "STEP_UP_REQUIRED"]);
    const code = await stepUp(sam, "child_create");
    const created = await create(sam, { displayName: "  Leo ", stepUpCode: code });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toEqual({ id: created.body.id, displayName: "Leo" });
    expect(await list(sam)).toEqual([
      {
        id: created.body.id,
        displayName: "Leo",
        settings: { notifications: false, theme: "system" },
        consentRequired: false,
        createdAt: T0,
        deviceCount: 0,
      },
    ]);
    expect(
      h.query(
        "SELECT kind, owner_user_id, child_consent_at, child_consent_version, onboarded_at, email FROM users WHERE id = ?",
        created.body.id,
      ),
    ).toEqual([
      {
        kind: "child",
        owner_user_id: sam.id,
        child_consent_at: T0,
        child_consent_version: "1",
        onboarded_at: T0,
        email: null,
      },
    ]);
    expect(events(sam.id, "child_created")).toBe(1);
    // The window: no code for 10 minutes from the verification, never extended by use.
    h.advance(9 * MINUTE);
    expect((await create(sam, { displayName: "Mia" })).status).toBe(201);
    h.advance(MINUTE);
    const closed = await create(sam, { displayName: "Ava" });
    expect([closed.status, errorOf(closed.body)]).toEqual([403, "STEP_UP_REQUIRED"]);
  });

  it("refuses a wrong, used or other-purpose code with INVALID_CODE", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const household = await stepUp(sam, "household");
    const other = await create(sam, { displayName: "Leo", stepUpCode: household });
    expect([other.status, errorOf(other.body)]).toEqual([400, "INVALID_CODE"]);
    const wrong = await create(sam, { displayName: "Leo", stepUpCode: "00000000" });
    expect([wrong.status, errorOf(wrong.body)]).toEqual([400, "INVALID_CODE"]);
    expect(await list(sam)).toEqual([]);
    // A used code is spent: once its window has closed, it opens nothing again.
    const used = await stepUp(sam, "child_create");
    expect((await create(sam, { displayName: "Ava", stepUpCode: used })).status).toBe(201);
    h.advance(10 * MINUTE);
    const reused = await create(sam, { displayName: "Bea", stepUpCode: used });
    expect([reused.status, errorOf(reused.body)]).toEqual([400, "INVALID_CODE"]);
    expect((await list(sam)).map((child) => child.displayName)).toEqual(["Ava"]);
    // A window is the session's own: another device of the same adult still needs a code.
    await newChild(sam);
    const elsewhere = { ...sam, cookie: await h.signIn(sam.email) };
    const second = await create(elsewhere, { displayName: "Mia" });
    expect([second.status, errorOf(second.body)]).toEqual([403, "STEP_UP_REQUIRED"]);
  });

  it("checks the body, the onboarding and the adult confirmation before the step-up", async () => {
    h = createHarness(ON);
    const sam = await adult();
    for (const body of [
      { displayName: "admin" },
      { displayName: "Leo", consent: false },
      { displayName: "Leo", consent: "yes" },
      { displayName: "Leo", extra: 1 },
    ]) {
      const response = await create(sam, body);
      expect([response.status, errorOf(response.body)]).toEqual([400, "BAD_REQUEST"]);
    }
    const noConsent = await call(h, sam, "POST", "/api/v1/household/children", {
      displayName: "Leo",
    });
    expect(noConsent.status).toBe(400);
    const unconfirmed = await signUp(h, "Kim");
    const refused = await create(unconfirmed, { displayName: "Leo" });
    expect([refused.status, errorOf(refused.body)]).toEqual([403, "ADULT_CONFIRMATION_REQUIRED"]);
    const fresh = await signUp(h, null);
    const notOnboarded = await create(fresh, { displayName: "Leo" });
    expect([notOnboarded.status, errorOf(notOnboarded.body)]).toEqual([403, "ONBOARDING_REQUIRED"]);
  });

  it("asks a re-prompted adult to confirm their age again first", async () => {
    h = createHarness(ON);
    const sam = await adult();
    h.exec("UPDATE users SET age_attested_min_age = 12 WHERE id = ?", sam.id);
    const refused = await create(sam, { displayName: "Leo" });
    expect([refused.status, errorOf(refused.body)]).toEqual([403, "ONBOARDING_REQUIRED"]);
  });

  it("caps live children per adult with 409 TOO_MANY_CHILDREN", async () => {
    h = createHarness({ ...ON, LIMIT_CHILDREN_PER_ADULT: "2" });
    const sam = await adult();
    await newChild(sam, "Leo");
    expect((await create(sam, { displayName: "Mia" })).status).toBe(201);
    const third = await create(sam, { displayName: "Ava" });
    expect([third.status, errorOf(third.body)]).toEqual([409, "TOO_MANY_CHILDREN"]);
    expect(await list(sam)).toHaveLength(2);
  });

  it("caps child names per 30 days, renames and deleted children included (429)", async () => {
    h = createHarness({ ...ON, LIMIT_CHILD_NAMES_30D: "3" });
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    expect((await patch(sam, leo, { displayName: "Ollie" })).status).toBe(200);
    // The same name again isn't a rename, and costs nothing.
    expect((await patch(sam, leo, { displayName: "Ollie" })).status).toBe(200);
    expect((await remove(sam, leo)).status).toBe(204);
    expect((await create(sam, { displayName: "Mia" })).status).toBe(201);
    const fourth = await create(sam, { displayName: "Ava" });
    expect([fourth.status, errorOf(fourth.body)]).toEqual([429, "RATE_LIMITED"]);
    const [mia] = await list(sam);
    const rename = await patch(sam, mia?.id ?? "", { displayName: "Bea" });
    expect([rename.status, errorOf(rename.body)]).toEqual([429, "RATE_LIMITED"]);
    h.advance(30 * DAY);
    // Half the previous window still counts: 3 × 0.5 + 1 ≤ 3.
    expect((await patch(sam, mia?.id ?? "", { displayName: "Bea" })).status).toBe(200);
  });

  it("is refused to a child's session", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const token = await createSession(h.platform.repos, leo, T0, undefined);
    const child: Player = { id: leo, email: "", name: "Leo", cookie: `__Host-sid=${token}` };
    for (const [method, path] of [
      ["GET", "/api/v1/household/children"],
      ["POST", "/api/v1/household/children"],
      ["PATCH", `/api/v1/household/children/${leo}`],
      ["DELETE", `/api/v1/household/children/${leo}`],
      ["POST", "/api/v1/me/step-up/otp"],
    ] as const) {
      const response = await call(
        h,
        child,
        method,
        path,
        method === "GET" || method === "DELETE" ? undefined : {},
      );
      expect([response.status, errorOf(response.body)], `${method} ${path}`).toEqual([
        403,
        "CHILD_NOT_ALLOWED",
      ]);
    }
  });
});

describe("PATCH /api/v1/household/children/:id (06 §9.2)", () => {
  it("answers 404 for someone else's child before any gate", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const kim = await adult("Kim");
    const stranger = await signUp(h, "Bo");
    for (const viewer of [kim, stranger]) {
      for (const body of [
        { consent: true },
        { displayName: "Ollie" },
        { settings: { notifications: false } },
      ]) {
        const response = await patch(viewer, leo, body);
        expect([response.status, errorOf(response.body)]).toEqual([404, "NOT_FOUND"]);
      }
      const removed = await remove(viewer, leo);
      expect([removed.status, errorOf(removed.body)]).toEqual([404, "NOT_FOUND"]);
    }
    // An id that isn't a child at all is the same 404.
    const self = await patch(sam, sam.id, { settings: { notifications: false } });
    expect([self.status, errorOf(self.body)]).toEqual([404, "NOT_FOUND"]);
    expect((await list(sam)).map((child) => child.displayName)).toEqual(["Leo"]);
  });

  it("refuses a malformed change with 400 BAD_REQUEST, writing nothing", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    for (const body of [
      { consent: false },
      { consent: "yes" },
      { nickname: "Ollie" },
      { settings: { theme: "purple" } },
      { settings: { notifications: "on" } },
      { settings: { notifications: true, colour: "red" } },
      { displayName: "admin" },
      { displayName: "" },
      { displayName: "Leo https://example.org" },
    ]) {
      const response = await patch(sam, leo, body);
      expect([response.status, errorOf(response.body)], JSON.stringify(body)).toEqual([
        400,
        "BAD_REQUEST",
      ]);
    }
    expect(await list(sam)).toMatchObject([
      { displayName: "Leo", settings: { notifications: false, theme: "system" } },
    ]);
  });

  it("takes the strictest gate among the fields sent", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    // Re-prompted (06 §5): the onboarded and adult gates refuse, the open fields don't.
    h.exec("UPDATE users SET age_attested_min_age = 12 WHERE id = ?", sam.id);
    const cases: [Record<string, unknown>, number][] = [
      [{ settings: { notifications: false } }, 200],
      [{}, 200],
      [{ displayName: "Ollie" }, 403],
      [{ settings: { theme: "dark" } }, 403],
      [{ settings: { notifications: true } }, 403],
      [{ settings: { notifications: false, theme: "dark" } }, 403],
      [{ consent: true }, 403],
    ];
    for (const [body, status] of cases) {
      const response = await patch(sam, leo, body);
      expect([response.status, errorOf(response.body)], JSON.stringify(body)).toEqual(
        status === 200 ? [200, undefined] : [403, "ONBOARDING_REQUIRED"],
      );
    }
    h.exec("UPDATE users SET age_attested_min_age = 13 WHERE id = ?", sam.id);
    const changed = await patch(sam, leo, {
      displayName: "Ollie",
      settings: { notifications: true, theme: "dark" },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      displayName: "Ollie",
      settings: { notifications: true, theme: "dark" },
    });
  });

  it("renews a consent to older wording as an adult action, outside the window with a code", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    h.exec("UPDATE users SET child_consent_version = '0' WHERE id = ?", leo);
    expect((await list(sam))[0]?.consentRequired).toBe(true);
    // The child's own changes stay open to the adult meanwhile.
    expect((await patch(sam, leo, { settings: { notifications: false } })).status).toBe(200);
    h.advance(10 * MINUTE);
    const refused = await patch(sam, leo, { consent: true });
    expect([refused.status, errorOf(refused.body)]).toEqual([403, "STEP_UP_REQUIRED"]);
    const wrongPurpose = await patch(sam, leo, {
      consent: true,
      stepUpCode: await stepUp(sam, "child_pair"),
    });
    expect([wrongPurpose.status, errorOf(wrongPurpose.body)]).toEqual([400, "INVALID_CODE"]);
    h.advance(MINUTE);
    const renewed = await patch(sam, leo, {
      consent: true,
      stepUpCode: await stepUp(sam, "household"),
    });
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    expect(renewed.body.consentRequired).toBe(false);
    expect(
      h.query("SELECT child_consent_at, child_consent_version FROM users WHERE id = ?", leo),
    ).toEqual([{ child_consent_at: T0 + 11 * MINUTE, child_consent_version: "1" }]);
    // The household code opened the window too.
    expect((await create(sam, { displayName: "Mia" })).status).toBe(201);
  });

  it("deletes the child's push subscriptions when notifications go off", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    expect((await patch(sam, leo, { settings: { notifications: true } })).status).toBe(200);
    await createSession(h.platform.repos, leo, T0, undefined);
    const [session] = h.query("SELECT id FROM sessions WHERE user_id = ?", leo);
    h.exec(
      "INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      leo,
      String(session?.["id"]),
      "https://push.example/1",
      "p",
      "a",
      T0,
    );
    expect((await list(sam))[0]?.deviceCount).toBe(1);
    expect((await patch(sam, leo, { settings: { notifications: false } })).status).toBe(200);
    expect(h.query("SELECT count(*) AS n FROM push_subscriptions WHERE user_id = ?", leo)).toEqual([
      { n: 0 },
    ]);
  });
});

describe("DELETE /api/v1/household/children/:id (06 §9.3, §9.11)", () => {
  it("deletes the child, writes child_deleted and sends a notice naming no child", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    // Open to a re-prompted adult: removing is never gated.
    h.exec("UPDATE users SET age_attested_min_age = 12 WHERE id = ?", sam.id);
    expect((await remove(sam, leo)).status).toBe(204);
    expect(await list(sam)).toEqual([]);
    expect(h.query("SELECT count(*) AS n FROM users WHERE id = ?", leo)).toEqual([{ n: 0 }]);
    expect(events(sam.id, "child_deleted")).toBe(1);
    const notice = await h.lastEmail(sam.email);
    expect(notice?.subject).toBe("A child profile was deleted from your Family Games household");
    expect(notice?.text).toContain(
      "A child profile was deleted from your household. If this wasn't you, sign in and check Settings › Household.",
    );
    expect(notice?.text).not.toContain("Leo");
    const again = await remove(sam, leo);
    expect([again.status, errorOf(again.body)]).toEqual([404, "NOT_FOUND"]);
  });

  it("skips the notice over the household notice cap, and alerts once", async () => {
    h = createHarness({ ...ON, LIMIT_HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY: "1" });
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    const mia = (await create(sam, { displayName: "Mia" })).body.id;
    const ava = (await create(sam, { displayName: "Ava" })).body.id;
    const notices = async () =>
      (await h.emails()).filter((email) => email.subject.startsWith("A child profile was deleted"))
        .length;
    for (const id of [leo, mia, ava]) expect((await remove(sam, id)).status).toBe(204);
    expect(await notices()).toBe(1);
    expect(
      h.logs.filter((line) => line["alert"] === "HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY"),
    ).toHaveLength(1);
    expect(events(sam.id, "child_deleted")).toBe(3);
  });
});

describe("a deleted child's games (04 §Account deletion step 2)", () => {
  /** An example game created by `creator` with `others` invited by address. */
  async function lobby(creator: Player, others: Player[], seats = others.length + 1) {
    // An hour apart: under the hourly email-invitee limit, and oldest first in a known order.
    h.advance(60 * MINUTE);
    return createGame(h, creator, {
      gameType: "example",
      seats,
      invitees: others.map((player) => ({ email: player.email })),
    });
  }

  /** Gives `stand`'s row in the game to the child: as if the child had been seated there. */
  const seatChild = (gameId: string, stand: Player, child: string) => {
    h.exec(
      "UPDATE game_players SET user_id = ? WHERE game_id = ? AND user_id = ?",
      child,
      gameId,
      stand.id,
    );
  };

  const stateOf = (gameId: string, userId: string | null) =>
    h.query(
      "SELECT state FROM game_players WHERE game_id = ? AND user_id IS ?",
      gameId,
      userId,
    )[0]?.["state"];

  const statusOf = (gameId: string) =>
    h.query("SELECT status FROM games WHERE id = ?", gameId)[0]?.["status"];

  it("cancels, leaves, declines and resigns for the child, so no game waits for it", async () => {
    h = gameHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const [kim, ann, bo] = [await signUp(h, "Kim"), await signUp(h, "Ann"), await signUp(h, "Bo")];
    // A lobby the child created, with Kim invited: cancelled.
    const created = await lobby(sam, [kim]);
    seatChild(created.id, sam, leo);
    // A lobby the child joined: left. One it is invited to: declined.
    const joined = await lobby(kim, [sam, ann], 4);
    expect((await transition(h, sam, joined.id, "accept")).status).toBe(200);
    seatChild(joined.id, sam, leo);
    const invited = await lobby(kim, [sam]);
    seatChild(invited.id, sam, leo);
    // A game under way where the child hasn't acted: declined. One where it has: resigned.
    const fresh = await lobby(kim, [sam, ann], 3);
    for (const player of [sam, ann]) await transition(h, player, fresh.id, "accept");
    if ((await getGame(h, kim, fresh.id)).game.status === "lobby") {
      await transition(h, kim, fresh.id, "start");
    }
    seatChild(fresh.id, sam, leo);
    const acted = await lobby(kim, [sam, bo], 3);
    for (const player of [sam, bo]) await transition(h, player, acted.id, "accept");
    if ((await getGame(h, kim, acted.id)).game.status === "lobby") {
      await transition(h, kim, acted.id, "start");
    }
    seatChild(acted.id, sam, leo);
    h.exec(
      "UPDATE game_players SET acted_once = 1 WHERE game_id = ? AND user_id = ?",
      acted.id,
      leo,
    );
    expect(statusOf(fresh.id)).toBe("active");
    expect(statusOf(acted.id)).toBe("active");

    expect((await remove(sam, leo)).status).toBe(204);
    await h.drain();
    expect(statusOf(created.id)).toBe("cancelled");
    expect(statusOf(joined.id)).toBe("lobby");
    expect(statusOf(invited.id)).toBe("declined");
    // The child's rows lost their user with the row (04 step 5).
    expect(stateOf(joined.id, null)).toBe("left");
    expect(stateOf(fresh.id, null)).toBe("out");
    expect(stateOf(acted.id, null)).toBe("out");
    expect(statusOf(fresh.id)).toBe("active");
    expect(statusOf(acted.id)).toBe("active");
    const outcomes = h.query(
      "SELECT game_id, out_reason FROM game_players WHERE user_id IS NULL AND game_id IN (?, ?) ORDER BY game_id = ?",
      fresh.id,
      acted.id,
      acted.id,
    );
    expect(outcomes.map((row) => row["out_reason"])).toEqual(["declined", "resigned"]);
    // The server acted, not the child (04 `game_actions.via`).
    for (const game of [fresh, acted]) {
      expect(
        h.query(
          "SELECT kind, via FROM game_actions WHERE game_id = ? ORDER BY seq DESC LIMIT 1",
          game.id,
        ),
      ).toEqual([{ kind: game === fresh ? "decline" : "resign", via: "system" }]);
    }
    expect(h.query("SELECT count(*) AS n FROM users WHERE id = ?", leo)).toEqual([{ n: 0 }]);
    expect(events(sam.id, "child_deleted")).toBe(1);
  });

  it("leaves what the request's budget doesn't cover to the sweep", async () => {
    h = gameHarness(ON, { deletionSteps: 1, deletionStepsPerRun: 2 });
    const sam = await adult();
    const leo = await newChild(sam);
    const kim = await signUp(h, "Kim");
    const games: string[] = [];
    for (let i = 0; i < 3; i++) {
      const game = await lobby(kim, [sam]);
      seatChild(game.id, sam, leo);
      games.push(game.id);
    }
    const at = h.platform.now().getTime();
    expect((await remove(sam, leo)).status).toBe(204);
    // Gone from the household at once, the row kept, marked, until its games are done.
    expect(await list(sam)).toEqual([]);
    expect(h.query("SELECT deletion_requested_at FROM users WHERE id = ?", leo)).toEqual([
      { deletion_requested_at: at },
    ]);
    expect(events(sam.id, "child_deleted")).toBe(0);
    expect(games.map(statusOf)).toEqual(["declined", "lobby", "lobby"]);
    const again = await remove(sam, leo);
    expect([again.status, errorOf(again.body)]).toEqual([404, "NOT_FOUND"]);
    // Two steps a run: the two games left, then the finishing batch.
    expect((await h.sweep()).deletions).toBe(0);
    expect((await h.sweep()).deletions).toBe(1);
    expect(games.map(statusOf)).toEqual(["declined", "declined", "declined"]);
    expect(h.query("SELECT count(*) AS n FROM users WHERE id = ?", leo)).toEqual([{ n: 0 }]);
    expect(events(sam.id, "child_deleted")).toBe(1);
  });

  it("deletes an adult's children first with DELETE /me, the sweep finishing what is left", async () => {
    h = gameHarness(ON, { deletionSteps: 1 });
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    // Oldest first: Leo's games take the request's one step.
    h.advance(MINUTE);
    const mia = (await create(sam, { displayName: "Mia" })).body.id;
    const kim = await signUp(h, "Kim");
    const games: string[] = [];
    for (const child of [leo, leo]) {
      const game = await lobby(kim, [sam]);
      seatChild(game.id, sam, child);
      games.push(game.id);
    }
    expect((await call(h, sam, "POST", "/api/v1/me/delete/otp", {})).status).toBe(202);
    const code = codeOf(await h.lastEmail(sam.email));
    expect((await call(h, sam, "DELETE", "/api/v1/me", { code })).status).toBe(204);
    // Unusable at once, deleted by the sweep after its children.
    expect((await call(h, sam, "GET", "/api/v1/me")).status).toBe(401);
    // One step: Leo's first game; Leo, Mia (no games, but no step left) and the adult wait.
    expect(
      h
        .query("SELECT id FROM users WHERE id IN (?, ?, ?)", sam.id, leo, mia)
        .map((row) => row["id"])
        .sort(),
    ).toEqual([sam.id, leo, mia].sort());
    expect(
      h.query(
        "SELECT count(*) AS n FROM users WHERE deletion_requested_at IS NULL AND id IN (?, ?, ?)",
        sam.id,
        leo,
        mia,
      ),
    ).toEqual([{ n: 0 }]);
    expect((await h.lastEmail(sam.email))?.subject).toBe(
      "Your Family Games account has been deleted",
    );
    await h.sweep();
    expect(
      h.query("SELECT count(*) AS n FROM users WHERE id IN (?, ?, ?)", sam.id, leo, mia),
    ).toEqual([{ n: 0 }]);
    expect(games.map(statusOf)).toEqual(["declined", "declined"]);
    // No household notice while the adult's own account goes (06 §9.3).
    const subjects = (await h.emails()).map((email) => email.subject);
    expect(subjects.filter((subject) => subject.startsWith("A child profile"))).toEqual([]);
  });

  it("deletes the adult in the request when the children's games fit", async () => {
    h = gameHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const kim = await signUp(h, "Kim");
    const game = await lobby(kim, [sam]);
    seatChild(game.id, sam, leo);
    expect((await call(h, sam, "POST", "/api/v1/me/delete/otp", {})).status).toBe(202);
    const code = codeOf(await h.lastEmail(sam.email));
    expect((await call(h, sam, "DELETE", "/api/v1/me", { code })).status).toBe(204);
    expect(h.query("SELECT count(*) AS n FROM users WHERE id IN (?, ?)", sam.id, leo)).toEqual([
      { n: 0 },
    ]);
    expect(statusOf(game.id)).toBe("declined");
  });
});

describe("deletion in steps, and a deletion pending (04 §Account deletion, 09 §3)", () => {
  async function lobby(creator: Player, others: Player[]) {
    h.advance(60 * MINUTE);
    return createGame(h, creator, {
      gameType: "example",
      seats: others.length + 1,
      invitees: others.map((player) => ({ email: player.email })),
    });
  }

  const seatChild = (gameId: string, stand: Player, child: string) => {
    h.exec(
      "UPDATE game_players SET user_id = ? WHERE game_id = ? AND user_id = ?",
      child,
      gameId,
      stand.id,
    );
  };

  const statusOf = (gameId: string) =>
    h.query("SELECT status FROM games WHERE id = ?", gameId)[0]?.["status"];

  const exists = (id: string) =>
    h.query("SELECT count(*) AS n FROM users WHERE id = ?", id)[0]?.["n"] === 1;

  const markOf = (id: string) =>
    h.query("SELECT deletion_requested_at AS at FROM users WHERE id = ?", id)[0]?.["at"];

  it("keeps a child whose game loses every race, and the sweep finishes it", async () => {
    h = gameHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const kim = await signUp(h, "Kim");
    const game = await lobby(kim, [sam]);
    seatChild(game.id, sam, leo);
    const games = h.platform.repos.games;
    const stale = vi.spyOn(games, "applyTransition").mockResolvedValue("stale");
    expect((await remove(sam, leo)).status).toBe(204);
    // Every attempt lost: the game still waits for no one it shouldn't, and the child stays,
    // marked and unlisted, for the sweep (a deleted child never holds a game up).
    expect(stale).toHaveBeenCalledTimes(4);
    expect(statusOf(game.id)).toBe("lobby");
    expect(exists(leo)).toBe(true);
    expect(markOf(leo)).not.toBeNull();
    expect(await list(sam)).toEqual([]);
    expect(events(sam.id, "child_deleted")).toBe(0);
    stale.mockRestore();
    expect((await h.sweep()).deletions).toBe(1);
    expect(statusOf(game.id)).toBe("declined");
    expect(exists(leo)).toBe(false);
    expect(events(sam.id, "child_deleted")).toBe(1);
  });

  it("passes over a game whose step always fails, so the other deletions go on, and alerts after a day", async () => {
    // The Worker's way: requests do step 1 only and the sweep does the rest, 3 steps a run.
    h = gameHarness(ON, { deletionSteps: 0, deletionStepsPerRun: 3 });
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    const mia = (await create(sam, { displayName: "Mia" })).body.id;
    const kim = await signUp(h, "Kim");
    const poisoned = await lobby(kim, [sam]);
    seatChild(poisoned.id, sam, leo);
    const fine = await lobby(kim, [sam]);
    seatChild(fine.id, sam, leo);
    const other = await lobby(kim, [sam]);
    seatChild(other.id, sam, mia);
    // Stored options the module refuses: every step of this game throws.
    h.exec("UPDATE games SET options = '{}' WHERE id = ?", poisoned.id);
    expect((await remove(sam, leo)).status).toBe(204);
    h.advance(MINUTE);
    expect((await remove(sam, mia)).status).toBe(204);
    // Step 1 only: both marked, every game as it was.
    expect([fine.id, other.id].map(statusOf)).toEqual(["lobby", "lobby"]);
    // Run 1: Leo's poisoned game fails and is passed over, his other game and Mia's go.
    expect((await h.sweep()).deletions).toBe(0);
    expect([poisoned.id, fine.id, other.id].map(statusOf)).toEqual([
      "lobby",
      "declined",
      "declined",
    ]);
    expect(h.logs.filter((line) => line["msg"] === "account deletion's game step failed")).toEqual([
      expect.objectContaining({ level: "warn", errorClass: "Error" }),
    ]);
    // Run 2: the poisoned game takes one step again, and Mia's deletion finishes anyway.
    expect((await h.sweep()).deletions).toBe(1);
    expect([exists(leo), exists(mia)]).toEqual([true, false]);
    // A day on, the operator hears of it, once a UTC day however many runs.
    const stalled = () => h.logs.filter((line) => line["alert"] === "account_deletion_stalled");
    expect(stalled()).toEqual([]);
    h.advance(DAY);
    await h.sweep();
    await h.sweep();
    expect(stalled()).toEqual([expect.objectContaining({ level: "error", accounts: 1 })]);
  });

  it("refuses sign-in to an adult whose deletion is pending, like a wrong code, and any session they still have", async () => {
    h = gameHarness(ON, { deletionSteps: 0 });
    const sam = await adult();
    await newChild(sam);
    const other = { ...sam, cookie: await h.signIn(sam.email) };
    expect((await call(h, sam, "POST", "/api/v1/me/delete/otp", {})).status).toBe(202);
    const code = codeOf(await h.lastEmail(sam.email));
    expect((await call(h, sam, "DELETE", "/api/v1/me", { code })).status).toBe(204);
    expect(exists(sam.id)).toBe(true);
    expect((await call(h, other, "GET", "/api/v1/me")).status).toBe(401);
    const failed = () => events(sam.id, "otp_failed");
    const before = failed();
    const signInCode = await h.requestCode(sam.email);
    const verify = await h.request("POST", "/api/v1/auth/otp/verify", {
      email: sam.email,
      code: signInCode,
    });
    expect([verify.status, errorOf(await verify.json())]).toEqual([400, "INVALID_CODE"]);
    expect(failed()).toBe(Number(before) + 1);
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", sam.id)).toEqual([
      { n: 0 },
    ]);
    // A session that survived a race is no session either.
    const token = await createSession(
      h.platform.repos,
      sam.id,
      h.platform.now().getTime(),
      undefined,
    );
    const raced = { ...sam, cookie: `__Host-sid=${token}` };
    expect((await call(h, raced, "GET", "/api/v1/me")).status).toBe(401);
    await h.sweep();
    expect(exists(sam.id)).toBe(false);
  });

  it("keeps an adult pending until their last child is gone, marking a child left unmarked", async () => {
    h = gameHarness(ON, { deletionSteps: 1, deletionStepsPerRun: 1 });
    const sam = await adult();
    const leo = await newChild(sam);
    const kim = await signUp(h, "Kim");
    const games: string[] = [];
    for (let i = 0; i < 2; i++) {
      const game = await lobby(kim, [sam]);
      seatChild(game.id, sam, leo);
      games.push(game.id);
    }
    expect((await call(h, sam, "POST", "/api/v1/me/delete/otp", {})).status).toBe(202);
    const code = codeOf(await h.lastEmail(sam.email));
    expect((await call(h, sam, "DELETE", "/api/v1/me", { code })).status).toBe(204);
    // A child the request left unmarked (one that stopped between its two marks).
    const ava = crypto.randomUUID();
    h.exec(
      "INSERT INTO users (id, kind, owner_user_id, display_name, settings, onboarded_at, created_at, updated_at) VALUES (?, 'child', ?, 'Ava', '{}', ?, ?, ?)",
      ava,
      sam.id,
      T0,
      T0,
      T0,
    );
    expect(markOf(ava)).toBeNull();
    await h.sweep(); // Leo's second game.
    expect(games.map(statusOf)).toEqual(["declined", "declined"]);
    await h.sweep(); // Leo's finishing batch.
    expect([exists(leo), exists(sam.id)]).toEqual([false, true]);
    await h.sweep(); // Ava marked.
    expect(markOf(ava)).not.toBeNull();
    expect(exists(sam.id)).toBe(true);
    await h.sweep(); // Ava's finishing batch.
    expect([exists(ava), exists(sam.id)]).toEqual([false, true]);
    await h.sweep(); // The adult, last.
    expect(exists(sam.id)).toBe(false);
  });

  it("warns at startup while child profiles are on with the placeholder consent wording", () => {
    h = createHarness(ON);
    expect(
      h.logs.filter(
        (line) => line["msg"] === "child profiles are on with the placeholder consent wording",
      ),
    ).toEqual([expect.objectContaining({ level: "warn", consentVersion: "1" })]);
    h.close();
    h = createHarness();
    expect(
      h.logs.filter(
        (line) => line["msg"] === "child profiles are on with the placeholder consent wording",
      ),
    ).toEqual([]);
  });
});

describe("with CHILD_PROFILES off (06 §9.1)", () => {
  /** A child of `adultId` seeded through the repositories, as if made while the setting was on. */
  async function seedChild(adultId: string): Promise<Player> {
    const id = crypto.randomUUID();
    await h.platform.repos.users.create({
      id,
      kind: "child",
      ownerUserId: adultId,
      displayName: "Leo",
      childConsentAt: T0,
      childConsentVersion: "1",
      onboardedAt: T0,
      createdAt: T0,
      updatedAt: T0,
    });
    const token = await createSession(h.platform.repos, id, T0, undefined);
    return { id, email: "", name: "Leo", cookie: `__Host-sid=${token}` };
  }

  it("keeps the list and the delete for an adult who manages children, and nothing else", async () => {
    h = createHarness();
    const sam = await signUp(h, "Sam");
    const leo = await seedChild(sam.id);
    const listed = await list(sam);
    expect(listed.map((child) => [child.id, child.deviceCount])).toEqual([[leo.id, 1]]);
    for (const [method, path, body] of [
      ["POST", "/api/v1/household/children", { displayName: "Mia", consent: true }],
      ["PATCH", `/api/v1/household/children/${leo.id}`, { settings: { notifications: false } }],
    ] as const) {
      const response = await call(h, sam, method, path, body);
      expect([response.status, errorOf(response.body)]).toEqual([404, "NOT_FOUND"]);
    }
    const stepUpCode = await call(h, sam, "POST", "/api/v1/me/step-up/otp", {
      purpose: "child_pair",
    });
    expect([stepUpCode.status, errorOf(stepUpCode.body)]).toEqual([400, "BAD_REQUEST"]);
    // A child's session counts as none: the household's 404, as for anyone else.
    const asChild = await call(h, leo, "GET", "/api/v1/household/children");
    expect([asChild.status, errorOf(asChild.body)]).toEqual([404, "NOT_FOUND"]);
    // Someone else's child is the same 404 as with the setting on.
    const kim = await signUp(h, "Kim");
    await seedChild(kim.id);
    const theirs = await remove(kim, leo.id);
    expect([theirs.status, errorOf(theirs.body)]).toEqual([404, "NOT_FOUND"]);
    expect((await remove(sam, leo.id)).status).toBe(204);
    expect(h.query("SELECT count(*) AS n FROM users WHERE id = ?", leo.id)).toEqual([{ n: 0 }]);
    expect(events(sam.id, "child_deleted")).toBe(1);
    // Once the last child is gone, the routes are the unregistered 404 for this adult too.
    const after = await call(h, sam, "GET", "/api/v1/household/children");
    expect([after.status, errorOf(after.body)]).toEqual([404, "NOT_FOUND"]);
  });

  it("answers the unregistered 404 without a session", async () => {
    h = createHarness();
    const sam = await signUp(h, "Sam");
    const leo = await seedChild(sam.id);
    for (const [method, path] of [
      ["GET", "/api/v1/household/children"],
      ["DELETE", `/api/v1/household/children/${leo.id}`],
    ] as const) {
      const response = await h.request(method, path, undefined, { cookie: null });
      expect([response.status, errorOf(await response.json())]).toEqual([404, "NOT_FOUND"]);
    }
  });
});
