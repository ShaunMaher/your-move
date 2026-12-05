/**
 * Pairing codes and child sessions over HTTP (docs/spec/06-auth.md §9.4, §9.9, 05 §Households and
 * child profiles, `POST /api/v1/auth/pair`, `logout-all`'s `signOutChildren`, 08 T33, T35, T36;
 * alpha A34): making a code behind the **adult** gate (its step-up, window or recent sign-in, with
 * ownership first), redeeming it with one answer for every failure and the same work, the limits
 * and the alert, the notices under the household notice cap, the handover, the eviction, the
 * child session's lifetimes on fake time, a child's devices and their sign-out (also in the reduced
 * Household with the setting off), the sweep of expired codes, and no code in any log line.
 */
import type { Repositories } from "@your-move/server";
import { createSession } from "@your-move/server/testing";
import { afterEach, describe, expect, it } from "vitest";

import { call, type Player, signUp } from "./games-support.js";
import {
  codeOf,
  cookieOf,
  createHarness,
  DAY,
  type Harness,
  PROD_ENV,
  T0,
} from "./test-harness.js";

const ON = { ...PROD_ENV, CHILD_PROFILES: "true" };
const MINUTE = 60_000;

let h: Harness;
afterEach(() => {
  h.close();
});

const errorOf = (body: unknown) => (body as { error?: { code?: string } } | null)?.error?.code;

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

/** Creates a child with a fresh `child_create` code (which also opens the 10-minute window). */
async function newChild(player: Player, displayName = "Leo"): Promise<string> {
  const created = await call<{ id: string }>(h, player, "POST", "/api/v1/household/children", {
    displayName,
    consent: true,
    stepUpCode: await stepUp(player, "child_create"),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

interface PairingCode {
  readonly code: string;
  readonly expiresAt: number;
}

const makeCode = (player: Player, childId: string, body: Record<string, unknown> = {}) =>
  call<PairingCode>(h, player, "POST", `/api/v1/household/children/${childId}/pairing-code`, body);

/** A fresh code for one of `player`'s children, made inside their window or recent sign-in. */
async function codeFor(player: Player, childId: string): Promise<string> {
  const made = await makeCode(player, childId);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.code;
}

interface PairOptions {
  readonly cookie?: string | null;
  readonly ip?: string;
  readonly headers?: Record<string, string>;
  readonly origin?: string | null;
}

/** Redeems a code as a device would: its answer, its body and its cookie when one is set. */
async function pair(code: string, options: PairOptions = {}) {
  const response = await h.request("POST", "/api/v1/auth/pair", { code }, options);
  const text = await response.text();
  const body = (text === "" ? null : JSON.parse(text)) as Record<string, unknown> | null;
  const header = response.headers.get("Set-Cookie");
  return {
    status: response.status,
    body,
    header,
    cookie: header === null ? null : cookieOf(response),
  };
}

/** A device signed in to `childId` with a fresh code; its cookie. */
async function device(player: Player, childId: string, options: PairOptions = {}): Promise<string> {
  const paired = await pair(await codeFor(player, childId), options);
  expect(paired.status, JSON.stringify(paired.body)).toBe(200);
  return paired.cookie ?? "";
}

const me = (cookie: string) => h.request("GET", "/api/v1/me", undefined, { cookie });

const events = (userId: string, type: string) =>
  h.query(
    "SELECT count(*) AS n FROM auth_events WHERE user_id = ? AND type = ?",
    userId,
    type,
  )[0]?.["n"];

const asPlayer = (cookie: string): Player => ({ id: "", email: "", name: "", cookie });

describe("POST /api/v1/household/children/:id/pairing-code (06 §9.4)", () => {
  it("makes a 10-character code for 10 minutes, stored only as its pair/v1 HMAC", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const made = await makeCode(sam, leo);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/u);
    expect(made.body.expiresAt).toBe(T0 + 10 * MINUTE);
    const rows = h.query("SELECT * FROM pairing_codes WHERE child_id = ?", leo);
    expect(rows).toEqual([
      {
        child_id: leo,
        code_hash: expect.stringMatching(/^[0-9a-f]{64}$/u) as unknown,
        created_by: sam.id,
        created_at: T0,
        expires_at: T0 + 10 * MINUTE,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(made.body.code);
    expect(events(sam.id, "child_pairing_code_created")).toBe(1);
    // A new code replaces the live one.
    const again = await codeFor(sam, leo);
    expect(h.query("SELECT count(*) AS n FROM pairing_codes WHERE child_id = ?", leo)).toEqual([
      { n: 1 },
    ]);
    expect((await pair(made.body.code)).status).toBe(400);
    expect((await pair(again)).status).toBe(200);
  });

  it("needs the child_pair step-up outside the window and 15 minutes after the sign-in", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    // Past the 10-minute window, and the sign-in still within 15 minutes: no code asked.
    h.advance(14 * MINUTE);
    expect((await makeCode(sam, leo)).status).toBe(201);
    h.advance(MINUTE + 1);
    const refused = await makeCode(sam, leo);
    expect([refused.status, errorOf(refused.body)]).toEqual([403, "STEP_UP_REQUIRED"]);
    const household = await stepUp(sam, "household");
    const other = await makeCode(sam, leo, { stepUpCode: household });
    expect([other.status, errorOf(other.body)]).toEqual([400, "INVALID_CODE"]);
    const wrong = await makeCode(sam, leo, { stepUpCode: "00000000" });
    expect([wrong.status, errorOf(wrong.body)]).toEqual([400, "INVALID_CODE"]);
    const code = await stepUp(sam, "child_pair");
    expect((await makeCode(sam, leo, { stepUpCode: code })).status).toBe(201);
    // The code opened the 10-minute window.
    h.advance(9 * MINUTE);
    expect((await makeCode(sam, leo)).status).toBe(201);
    h.advance(MINUTE);
    expect(errorOf((await makeCode(sam, leo)).body)).toBe("STEP_UP_REQUIRED");
    // A fresh sign-in is proof of presence again.
    const fresh = { ...sam, cookie: await h.signIn(sam.email) };
    expect((await makeCode(fresh, leo)).status).toBe(201);
  });

  it("resolves the child before any gate: another household's child is 404, never a gate", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const kim = await adult("Kim");
    const leo = await newChild(sam);
    h.exec("UPDATE users SET child_consent_version = '0' WHERE id = ?", leo);
    h.advance(20 * MINUTE);
    for (const id of [leo, "no-such-child", kim.id]) {
      const refused = await makeCode(kim, id);
      expect([refused.status, errorOf(refused.body)]).toEqual([404, "NOT_FOUND"]);
    }
  });

  it("checks the adult gates in order: onboarding, adult confirmation, consent, step-up", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    h.exec("UPDATE users SET child_consent_version = '0' WHERE id = ?", leo);
    const consent = await makeCode(sam, leo);
    expect([consent.status, errorOf(consent.body)]).toEqual([403, "CONSENT_REQUIRED"]);
    h.exec("UPDATE users SET adult_attested_age = 17 WHERE id = ?", sam.id);
    const adultGate = await makeCode(sam, leo);
    expect([adultGate.status, errorOf(adultGate.body)]).toEqual([
      403,
      "ADULT_CONFIRMATION_REQUIRED",
    ]);
    h.exec("UPDATE users SET age_attested_min_age = 12 WHERE id = ?", sam.id);
    const onboarding = await makeCode(sam, leo);
    expect([onboarding.status, errorOf(onboarding.body)]).toEqual([403, "ONBOARDING_REQUIRED"]);
    expect(h.query("SELECT count(*) AS n FROM pairing_codes")).toEqual([{ n: 0 }]);
  });

  it("makes at most LIMIT_PAIRING_CODES_USER_DAY codes a day per adult", async () => {
    h = createHarness({ ...ON, LIMIT_PAIRING_CODES_USER_DAY: "2" });
    const sam = await adult();
    const leo = await newChild(sam);
    const mia = await newChild(sam, "Mia");
    expect((await makeCode(sam, leo)).status).toBe(201);
    expect((await makeCode(sam, mia)).status).toBe(201);
    const third = await makeCode(sam, leo);
    expect([third.status, errorOf(third.body)]).toEqual([429, "RATE_LIMITED"]);
    h.advance(2 * DAY);
    expect((await codeFor({ ...sam, cookie: await h.signIn(sam.email) }, leo)).length).toBe(10);
  });

  it("is refused to a child's session and is the unregistered 404 with the setting off", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const child = asPlayer(await device(sam, leo));
    const refused = await makeCode(child, leo);
    expect([refused.status, errorOf(refused.body)]).toEqual([403, "CHILD_NOT_ALLOWED"]);
    h.close();
    h = createHarness();
    const kim = await signUp(h, "Kim");
    const off = await makeCode(kim, "x");
    expect([off.status, errorOf(off.body)]).toEqual([404, "NOT_FOUND"]);
  });
});

describe("POST /api/v1/auth/pair (06 §9.4, 08 T33)", () => {
  it("signs the child in for 30 days, emails its adult a notice naming no child, and writes child_paired", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    const code = await codeFor(sam, leo);
    const paired = await pair(`${code.slice(0, 5).toLowerCase()}-${code.slice(5)}`, {
      headers: { "User-Agent": "Child's tablet" },
    });
    expect(paired.status, JSON.stringify(paired.body)).toBe(200);
    expect(paired.body).toEqual({
      user: { id: leo, kind: "child", displayName: "Leo" },
      needsOnboarding: false,
    });
    expect(paired.header).toMatch(
      /^__Host-sid=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=15552000$/u,
    );
    const mine = await me(paired.cookie ?? "");
    expect(await mine.json()).toMatchObject({
      id: leo,
      kind: "child",
      email: null,
      displayName: "Leo",
      adultName: "Sam",
      needsOnboarding: false,
      settings: { theme: "system", notifications: false },
    });
    expect(
      h.query("SELECT created_at, expires_at, user_agent FROM sessions WHERE user_id = ?", leo),
    ).toEqual([{ created_at: T0, expires_at: T0 + 30 * DAY, user_agent: "Child's tablet" }]);
    const notice = await h.lastEmail(sam.email);
    expect(notice?.subject).toBe("A device was signed in to your Family Games household");
    expect(notice?.text).toContain(
      "A device was signed in to a profile in your household. If this wasn't you, open Settings › Household and sign it out.",
    );
    expect(`${notice?.text ?? ""}${notice?.html ?? ""}`).not.toContain("Leo");
    expect(`${notice?.text ?? ""}${notice?.html ?? ""}`).not.toContain(code);
    expect(
      h.query("SELECT ip_hash FROM auth_events WHERE user_id = ? AND type = 'child_paired'", leo),
    ).toEqual([{ ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/u) as unknown }]);
    // Single use.
    const reused = await pair(code);
    expect([reused.status, errorOf(reused.body)]).toEqual([400, "INVALID_CODE"]);
  });

  it.each([
    ["O as 0 and I, L as 1", (code: string) => code.replace(/0/gu, "O").replace(/1/gu, "l")],
    ["spaces and dashes", (code: string) => ` ${code.slice(0, 5)} - ${code.slice(5)} `],
    ["lower case", (code: string) => code.toLowerCase()],
  ])("reads %s", async (_case, typed) => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    expect((await pair(typed(await codeFor(sam, leo)))).status).toBe(200);
  });

  it.each(["", "ABC", "K7Q2M9XH4PP", "K7Q2M9XH4U", "K7Q2M9XH4!"])(
    "refuses a malformed code %j as BAD_REQUEST, before any limit",
    async (code) => {
      h = createHarness({ ...ON, LIMIT_PAIR_IP_HOUR: "1" });
      for (let i = 0; i < 3; i++) {
        const refused = await pair(code);
        expect([refused.status, errorOf(refused.body)]).toEqual([400, "BAD_REQUEST"]);
      }
    },
  );

  it("answers every failure alike, with the same repository calls (Q3)", async () => {
    const calls: string[] = [];
    let recording = false;
    const wrapRepos = (repos: Repositories): Repositories =>
      Object.fromEntries(
        Object.entries(repos).map(([name, repo]) => [
          name,
          new Proxy(repo as object, {
            get(target, property, receiver) {
              const value: unknown = Reflect.get(target, property, receiver);
              if (typeof value !== "function") return value;
              return (...args: unknown[]) => {
                if (recording) calls.push(`${name}.${String(property)}`);
                return (value as (...a: unknown[]) => unknown).apply(target, args);
              };
            },
          }),
        ]),
      ) as unknown as Repositories;
    h = createHarness(ON, { wrapRepos });
    const sam = await adult();
    const leo = await newChild(sam);
    const mia = await newChild(sam, "Mia");
    const ava = await newChild(sam, "Ava");
    const used = await codeFor(sam, leo);
    recording = true;
    expect((await pair(used)).status).toBe(200);
    recording = false;
    // The batch answers everything the notices need: nothing read after it commits can turn the
    // signed-in device into an error (A34 review P-6). The notice cap is the only call after it.
    expect(calls).toEqual(["rateLimits.hit", "household.redeemPairingCode", "rateLimits.hit"]);
    const expired = await codeFor(sam, mia);
    const paused = await codeFor(sam, ava);
    const ofDeleted = await codeFor(sam, await newChild(sam, "Bea"));
    const deletedId = String(h.query("SELECT id FROM users WHERE display_name = 'Bea'")[0]?.["id"]);
    expect((await call(h, sam, "DELETE", `/api/v1/household/children/${deletedId}`)).status).toBe(
      204,
    );
    // The adult is paused (no adult confirmation for a raised ADULT_AGE): Ava can't be paired.
    const answers: { body: string; calls: string[] }[] = [];
    const attempt = async (code: string) => {
      calls.length = 0;
      recording = true;
      const refused = await pair(code);
      recording = false;
      expect([refused.status, refused.header]).toEqual([400, null]);
      const { error } = refused.body as { error: { code: string; message: string } };
      answers.push({ body: `${error.code} ${error.message}`, calls: [...calls] });
    };
    h.advance(11 * MINUTE);
    await attempt(expired);
    h.setTime(T0);
    await attempt(used);
    await attempt("ZZZZZZZZZZ");
    await attempt(ofDeleted);
    h.exec("UPDATE users SET adult_attested_age = NULL WHERE id = ?", sam.id);
    await attempt(paused);
    expect(new Set(answers.map((answer) => answer.body))).toEqual(
      new Set(["INVALID_CODE That code is wrong or has expired."]),
    );
    const [first, ...rest] = answers;
    for (const answer of rest) expect(answer.calls).toEqual(first?.calls);
    expect(first?.calls).toContain("household.redeemPairingCode");
  });

  it("limits redemptions per IP bucket, every well-formed code counted, IPv6 by /64", async () => {
    h = createHarness({ ...ON, LIMIT_PAIR_IP_HOUR: "2" });
    const sam = await adult();
    const leo = await newChild(sam);
    expect((await pair("ZZZZZZZZZZ")).status).toBe(400);
    expect((await pair("ZZZZZZZZZZ")).status).toBe(400);
    const code = await codeFor(sam, leo);
    const limited = await pair(code);
    expect([limited.status, errorOf(limited.body)]).toEqual([429, "RATE_LIMITED"]);
    // Refused before the lookup: the code is still good from elsewhere.
    expect((await pair(code, { ip: "203.0.113.77" })).status).toBe(200);
    // One IPv6 /64 is one bucket.
    for (const ip of ["2001:db8:1:2::1", "2001:db8:1:2::2"]) {
      expect((await pair("ZZZZZZZZZZ", { ip })).status).toBe(400);
    }
    expect((await pair("ZZZZZZZZZZ", { ip: "2001:db8:1:2::3" })).status).toBe(429);
    h.advance(2 * 60 * MINUTE);
    expect((await pair("ZZZZZZZZZZ")).status).toBe(400);
  });

  it("alerts once an hour over LIMIT_PAIR_FAIL_GLOBAL_HOUR failures and goes on redeeming", async () => {
    h = createHarness({ ...ON, LIMIT_PAIR_FAIL_GLOBAL_HOUR: "2" });
    const sam = await adult();
    const leo = await newChild(sam);
    for (let i = 0; i < 5; i++) {
      expect((await pair("ZZZZZZZZZZ", { ip: `203.0.113.${String(10 + i)}` })).status).toBe(400);
    }
    expect(h.logs.filter((line) => line["alert"] === "PAIR_FAIL_GLOBAL_HOUR")).toHaveLength(1);
    expect((await pair(await codeFor(sam, leo), { ip: "203.0.113.99" })).status).toBe(200);
  });

  it("refuses a bearer token, a foreign Origin, and is the unregistered 404 with the setting off", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const code = await codeFor(sam, leo);
    const bearer = await pair(code, { headers: { Authorization: "Bearer ym_pat_x" } });
    expect([bearer.status, errorOf(bearer.body)]).toEqual([400, "BAD_REQUEST"]);
    const foreign = await pair(code, { origin: "https://evil.example" });
    expect([foreign.status, errorOf(foreign.body)]).toEqual([403, "BAD_ORIGIN"]);
    // A cookie-carrying request needs this instance's Origin.
    const noOrigin = await pair(code, { cookie: sam.cookie, origin: null });
    expect([noOrigin.status, errorOf(noOrigin.body)]).toEqual([403, "BAD_ORIGIN"]);
    expect((await pair(code)).status).toBe(200);
    h.close();
    h = createHarness();
    for (const body of [{ code: "ZZZZZZZZZZ" }, { code: 1 }, {}]) {
      const response = await h.request("POST", "/api/v1/auth/pair", body);
      expect(response.status).toBe(404);
      expect(errorOf(await response.json())).toBe("NOT_FOUND");
    }
  });

  it("never logs a code, made, redeemed or refused (08 T33)", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const used = await codeFor(sam, leo);
    expect((await pair(used)).status).toBe(200);
    const refused = await codeFor(sam, leo);
    await pair(`${refused.slice(0, 9)}${refused.endsWith("Z") ? "Y" : "Z"}`);
    expect((await pair(used)).status).toBe(400);
    await pair(`${used}!`);
    await h.drain();
    const logged = JSON.stringify(h.logs);
    expect(logged).not.toContain(used);
    expect(logged).not.toContain(refused);
    expect(logged).not.toContain(refused.slice(0, 9));
  });
});

describe("the handover and the notices (06 §9.4, 08 T36, T39)", () => {
  it("ends the adult's own session on the device, with its push subscription", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const [own] = h.query("SELECT id FROM sessions WHERE user_id = ?", sam.id);
    h.exec(
      "INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      sam.id,
      String(own?.["id"]),
      "https://push.example/adult",
      "p",
      "a",
      T0,
    );
    const code = await codeFor(sam, leo);
    const paired = await pair(code, { cookie: sam.cookie });
    expect(paired.status).toBe(200);
    expect(paired.cookie).not.toBe(sam.cookie);
    expect((await me(sam.cookie)).status).toBe(401);
    expect(h.query("SELECT count(*) AS n FROM push_subscriptions")).toEqual([{ n: 0 }]);
    // Only the paired-device notice: the session ended was no child's.
    const subjects = (await h.emails()).filter((e) => e.to === sam.email).map((e) => e.subject);
    expect(subjects.filter((s) => s.includes("moved"))).toEqual([]);
  });

  it("tells another child's adult when their child's device is signed in to another profile", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const kim = await adult("Kim");
    const leo = await newChild(sam, "Leo");
    const ava = await newChild(kim, "Ava");
    const avaDevice = await device(kim, ava);
    const paired = await pair(await codeFor(sam, leo), { cookie: avaDevice });
    expect(paired.status).toBe(200);
    expect((await me(avaDevice)).status).toBe(401);
    const moved = await h.lastEmail(kim.email);
    expect(moved?.subject).toBe("A device in your Family Games household moved to another profile");
    expect(moved?.text).toContain(
      "A device that was signed in to a profile in your household has been signed in to another profile.",
    );
    for (const name of ["Leo", "Ava"]) {
      expect(`${moved?.text ?? ""}${moved?.html ?? ""}`).not.toContain(name);
    }
    expect((await h.lastEmail(sam.email))?.subject).toBe(
      "A device was signed in to your Family Games household",
    );
  });

  it("sends one combined notice to an adult whose device moves between their own children; none moved for the same child", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam, "Leo");
    const mia = await newChild(sam, "Mia");
    const notices = async () =>
      (await h.emails()).filter((e) => e.to === sam.email && e.subject.startsWith("A device"));
    const leoDevice = await device(sam, leo);
    const again = await device(sam, leo, { cookie: leoDevice });
    expect((await notices()).map((e) => e.subject.includes("moved"))).toEqual([false, false]);
    await device(sam, mia, { cookie: again });
    // One notice for the redemption, not two (06 §9.4, A34 review P-5): the combined one.
    const all = await notices();
    expect(all).toHaveLength(3);
    const combined = all.at(-1);
    expect(combined?.subject).toBe(
      "A device in your Family Games household moved to another profile",
    );
    expect(combined?.text).toContain(
      "A device that was signed in to a profile in your household has been signed in to another profile in your household. If this wasn't you, open Settings › Household and sign it out.",
    );
    for (const name of ["Leo", "Mia"]) {
      expect(`${combined?.text ?? ""}${combined?.html ?? ""}`).not.toContain(name);
    }
    expect(
      h.query("SELECT count(*) AS n FROM rate_limits WHERE key LIKE 'HOUSEHOLD_NOTICE%'"),
    ).toEqual([{ n: 1 }]);
  });

  it("skips the notices over the household notice cap, and alerts once", async () => {
    h = createHarness({ ...ON, LIMIT_HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY: "1" });
    const sam = await adult();
    const leo = await newChild(sam);
    await device(sam, leo);
    await device(sam, leo);
    const notices = (await h.emails()).filter((e) => e.subject.startsWith("A device was signed"));
    expect(notices).toHaveLength(1);
    expect(
      h.logs.filter((line) => line["alert"] === "HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY"),
    ).toHaveLength(1);
    expect(events(leo, "child_paired")).toBe(2);
  });
});

describe("child sessions (06 §9.4, 08 T36)", () => {
  it("keeps at most 3 devices: a fourth signs the least recently used out", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const first = await device(sam, leo);
    h.advance(MINUTE);
    const second = await device(sam, leo);
    h.advance(MINUTE);
    const third = await device(sam, leo);
    // The first is used again (an hour on, so it is seen): the second is now the oldest seen.
    h.advance(60 * MINUTE);
    expect((await me(first)).status).toBe(200);
    await h.drain();
    const fourth = await device({ ...sam, cookie: await h.signIn(sam.email) }, leo);
    expect((await me(second)).status).toBe(401);
    for (const kept of [first, third, fourth]) expect((await me(kept)).status).toBe(200);
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", leo)).toEqual([
      { n: 3 },
    ]);
  });

  it("lives 30 days since its last use", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const cookie = await device(sam, leo);
    for (let i = 0; i < 3; i++) {
      h.advance(29 * DAY);
      expect((await me(cookie)).status).toBe(200);
      await h.drain();
    }
    h.advance(30 * DAY);
    expect((await me(cookie)).status).toBe(401);
    // Expired, it is gone: the adult's devices list says so.
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", leo)).toEqual([
      { n: 0 },
    ]);
  });

  it("lives 180 days at most, however often it is used", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const cookie = await device(sam, leo);
    for (let day = 20; day < 180; day += 20) {
      h.setTime(T0 + day * DAY);
      expect((await me(cookie)).status, `day ${String(day)}`).toBe(200);
      await h.drain();
    }
    h.setTime(T0 + 180 * DAY - 1);
    expect((await me(cookie)).status).toBe(200);
    h.setTime(T0 + 180 * DAY);
    expect((await me(cookie)).status).toBe(401);
  });

  it("can't sign itself out everywhere; its sign-out ends only its own session", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const one = await device(sam, leo);
    const two = await device(sam, leo);
    const everywhere = await h.request("POST", "/api/v1/auth/logout-all", {}, { cookie: one });
    expect([everywhere.status, errorOf(await everywhere.json())]).toEqual([
      403,
      "CHILD_NOT_ALLOWED",
    ]);
    expect((await h.request("POST", "/api/v1/auth/logout", {}, { cookie: one })).status).toBe(204);
    expect((await me(one)).status).toBe(401);
    expect((await me(two)).status).toBe(200);
  });
});

interface Device {
  readonly id: string;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly userAgent: string | null;
}

describe("a child's devices (06 §9.9, 05 §Households)", () => {
  const devices = async (player: Player, childId: string) => {
    const listed = await call<{ devices: Device[] }>(
      h,
      player,
      "GET",
      `/api/v1/household/children/${childId}/devices`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    return listed.body.devices;
  };

  it("lists the live devices and signs one out, then all, each with child_device_signed_out", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const tablet = await device(sam, leo, { headers: { "User-Agent": "Tablet" } });
    h.advance(MINUTE);
    const phone = await device(sam, leo, { headers: { "User-Agent": "Phone" } });
    h.advance(MINUTE);
    const laptop = await device(sam, leo, { headers: { "User-Agent": "Laptop" } });
    const listed = await devices(sam, leo);
    expect(listed.map((d) => d.userAgent)).toEqual(["Laptop", "Phone", "Tablet"]);
    expect(listed[2]).toMatchObject({ createdAt: T0, lastSeenAt: T0 });
    const tabletId = listed[2]?.id ?? "";
    expect(
      (await call(h, sam, "DELETE", `/api/v1/household/children/${leo}/devices/${tabletId}`))
        .status,
    ).toBe(204);
    expect((await me(tablet)).status).toBe(401);
    expect((await me(phone)).status).toBe(200);
    expect(events(sam.id, "child_device_signed_out")).toBe(1);
    const again = await call(
      h,
      sam,
      "DELETE",
      `/api/v1/household/children/${leo}/devices/${tabletId}`,
    );
    expect([again.status, errorOf(again.body)]).toEqual([404, "NOT_FOUND"]);
    // A code someone may have seen stops working with Sign out everywhere (A34 review S-3).
    const seen = await codeFor(sam, leo);
    expect((await call(h, sam, "DELETE", `/api/v1/household/children/${leo}/devices`)).status).toBe(
      204,
    );
    expect(errorOf((await pair(seen)).body)).toBe("INVALID_CODE");
    for (const cookie of [phone, laptop]) expect((await me(cookie)).status).toBe(401);
    expect(await devices(sam, leo)).toEqual([]);
    expect(events(sam.id, "child_device_signed_out")).toBe(2);
    const list = await call<{ children: { deviceCount: number }[] }>(
      h,
      sam,
      "GET",
      "/api/v1/household/children",
    );
    expect(list.body.children[0]?.deviceCount).toBe(0);
  });

  it("answers 404 for another household's child or session, and for the adult's own session", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const kim = await adult("Kim");
    const leo = await newChild(sam);
    const ava = await newChild(kim, "Ava");
    await device(sam, leo);
    await device(kim, ava);
    const [avaSession] = h.query("SELECT id FROM sessions WHERE user_id = ?", ava);
    const [samSession] = h.query("SELECT id FROM sessions WHERE user_id = ?", sam.id);
    for (const [method, path] of [
      ["GET", `/api/v1/household/children/${ava}/devices`],
      ["DELETE", `/api/v1/household/children/${ava}/devices`],
      ["DELETE", `/api/v1/household/children/${ava}/devices/${String(avaSession?.["id"])}`],
      ["DELETE", `/api/v1/household/children/${leo}/devices/${String(avaSession?.["id"])}`],
      ["DELETE", `/api/v1/household/children/${leo}/devices/${String(samSession?.["id"])}`],
    ] as const) {
      const refused = await call(h, sam, method, path);
      expect([refused.status, errorOf(refused.body)], `${method} ${path}`).toEqual([
        404,
        "NOT_FOUND",
      ]);
    }
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", ava)).toEqual([
      { n: 1 },
    ]);
  });

  it("keeps the devices routes for a managing adult with the setting off (06 §9.1)", async () => {
    h = createHarness(PROD_ENV);
    const sam = await signUp(h, "Sam");
    const kim = await signUp(h, "Kim");
    // A child made while the setting was on, with a device signed in.
    const leo = crypto.randomUUID();
    await h.platform.repos.users.create({
      id: leo,
      kind: "child",
      ownerUserId: sam.id,
      displayName: "Leo",
      childConsentAt: T0,
      childConsentVersion: "1",
      onboardedAt: T0,
      createdAt: T0,
      updatedAt: T0,
    });
    await createSession(h.platform.repos, leo, T0, "Tablet", "child");
    const listed = await call<{ devices: Device[] }>(
      h,
      sam,
      "GET",
      `/api/v1/household/children/${leo}/devices`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.devices.map((d) => d.userAgent)).toEqual(["Tablet"]);
    const made = await call(h, sam, "POST", `/api/v1/household/children/${leo}/pairing-code`, {});
    expect([made.status, errorOf(made.body)]).toEqual([404, "NOT_FOUND"]);
    const notManaging = await call(h, kim, "GET", `/api/v1/household/children/${leo}/devices`);
    expect([notManaging.status, errorOf(notManaging.body)]).toEqual([404, "NOT_FOUND"]);
    expect((await call(h, sam, "DELETE", `/api/v1/household/children/${leo}/devices`)).status).toBe(
      204,
    );
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", leo)).toEqual([
      { n: 0 },
    ]);
    expect(events(sam.id, "child_device_signed_out")).toBe(1);
    // A second device, then logout-all's signOutChildren, which only restricts, works too.
    await createSession(h.platform.repos, leo, T0, undefined, "child");
    const everywhere = await h.request(
      "POST",
      "/api/v1/auth/logout-all",
      { signOutChildren: true },
      { cookie: sam.cookie },
    );
    expect(everywhere.status).toBe(204);
    expect(h.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?", leo)).toEqual([
      { n: 0 },
    ]);
  });
});

describe("POST /api/v1/auth/logout-all with signOutChildren (06 §9.9)", () => {
  it("signs out every child's devices and deletes their live codes, only when asked", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    const mia = await newChild(sam, "Mia");
    const leoDevice = await device(sam, leo);
    const miaDevice = await device(sam, mia);
    const live = await codeFor(sam, leo);
    const keep = await h.request("POST", "/api/v1/auth/logout-all", {}, { cookie: sam.cookie });
    expect(keep.status).toBe(204);
    for (const cookie of [leoDevice, miaDevice]) expect((await me(cookie)).status).toBe(200);
    expect(events(sam.id, "child_device_signed_out")).toBe(0);
    const again = { ...sam, cookie: await h.signIn(sam.email) };
    const all = await h.request(
      "POST",
      "/api/v1/auth/logout-all",
      { signOutChildren: true },
      { cookie: again.cookie },
    );
    expect(all.status).toBe(204);
    for (const cookie of [leoDevice, miaDevice, again.cookie]) {
      expect((await me(cookie)).status).toBe(401);
    }
    expect(h.query("SELECT count(*) AS n FROM pairing_codes")).toEqual([{ n: 0 }]);
    expect((await pair(live)).status).toBe(400);
    expect(events(sam.id, "child_device_signed_out")).toBe(1);
  });
});

describe("the sweep (03 §8, 06 §9.11)", () => {
  it("deletes expired pairing codes", async () => {
    h = createHarness(ON);
    const sam = await adult();
    const leo = await newChild(sam);
    await codeFor(sam, leo);
    expect((await h.sweep()).pairingCodes).toBe(0);
    h.advance(10 * MINUTE);
    expect((await h.sweep()).pairingCodes).toBe(1);
    expect(h.query("SELECT count(*) AS n FROM pairing_codes")).toEqual([{ n: 0 }]);
  });
});
