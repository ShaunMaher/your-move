/**
 * Feedback (alpha A28; docs/spec/05-api.md §Feedback, 08 §4, T32, 06 §5): what is accepted and
 * stored, what is refused (kinds, lengths, control characters, screens that aren't route patterns),
 * the onboarding gate, the limits with nothing stored when refused, and that the text never reaches
 * a log. The real app on a real SQLite database.
 */
import { afterEach, describe, expect, it } from "vitest";

import { call, type ErrorBody, signUp } from "./games-support.js";
import { createHarness, HOUR, type Harness, PROD_ENV } from "./test-harness.js";

let h: Harness;
afterEach(() => {
  h.close();
});

const code = (body: unknown): string | undefined => (body as Partial<ErrorBody>).error?.code;

const stored = (userId: string) =>
  h.query(
    "SELECT kind, text, screen, app_version, user_agent, created_at FROM feedback WHERE user_id = ? ORDER BY rowid",
    userId,
  );

const IDEA = { kind: "idea", text: "A rematch button on the list?" } as const;

describe("POST /api/v1/feedback", () => {
  it("stores what was sent with the time, the account and the user agent, and answers its id", async () => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    const response = await h.request(
      "POST",
      "/api/v1/feedback",
      {
        kind: "bug",
        text: "  The board\tdoesn't\nload.  ",
        screen: "/g/:id",
        appVersion: "0a1b2c3d4e5f",
      },
      { cookie: ada.cookie, headers: { "User-Agent": `Mozilla/5.0 ${"x".repeat(400)}` } },
    );
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(h.query("SELECT id, user_id FROM feedback")).toEqual([{ id, user_id: ada.id }]);
    expect(stored(ada.id)).toEqual([
      {
        kind: "bug",
        // Trimmed; the tab and line feed inside are kept.
        text: "The board\tdoesn't\nload.",
        screen: "/g/:id",
        app_version: "0a1b2c3d4e5f",
        user_agent: `Mozilla/5.0 ${"x".repeat(400)}`.slice(0, 256),
        created_at: h.platform.now().getTime(),
      },
    ]);
  });

  it("stores no screen, version or user agent when none is sent", async () => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    expect(stored(ada.id)).toEqual([
      expect.objectContaining({ screen: null, app_version: null, user_agent: null }),
    ]);
  });

  it.each([
    ["/"],
    ["/new"],
    ["/g/:id"],
    ["/settings"],
    ["/settings/word-lists"],
    ["/help/word-lists"],
    ["/a/b/c/:d"],
  ])("accepts the route pattern %s", async (screen) => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    expect((await call(h, ada, "POST", "/api/v1/feedback", { ...IDEA, screen })).status).toBe(201);
  });

  it("accepts exactly 2,000 characters, counted after trimming", async () => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    const text = `${"é".repeat(1999)}z`;
    expect(
      (await call(h, ada, "POST", "/api/v1/feedback", { kind: "bug", text: ` ${text}\n ` })).status,
    ).toBe(201);
    expect(stored(ada.id)[0]?.["text"]).toBe(text);
  });

  it.each([
    ["no kind", { text: "hello" }],
    ["an unknown kind", { kind: "complaint", text: "hello" }],
    ["no text", { kind: "bug" }],
    ["an empty text", { kind: "bug", text: "" }],
    ["only spaces", { kind: "bug", text: " \n\t " }],
    ["2,001 characters", { kind: "bug", text: "a".repeat(2001) }],
    ["a bell", { kind: "bug", text: "ding\u0007" }],
    ["an escape sequence", { kind: "bug", text: "\u001b[2Jcleared" }],
    ["a carriage return", { kind: "bug", text: "one\r\ntwo" }],
    ["a NUL", { kind: "bug", text: "a\u0000b" }],
    ["a C1 control", { kind: "bug", text: "a\u0085b" }],
    ["a full URL as the screen", { ...IDEA, screen: "https://play.example.org/g/abc" }],
    ["a game id in the screen", { ...IDEA, screen: "/g/3f2b8c1e-0d4a-4b9e-9a51-2c7d8e6f1a20" }],
    ["a query string", { ...IDEA, screen: "/new?type=words" }],
    ["a join-link fragment", { ...IDEA, screen: "/join#Qm9vMTIzNDU2Nzg5MGFi" }],
    ["a join-link token as a segment", { ...IDEA, screen: "/join/Qm9vMTIzNDU2Nzg5MGFi" }],
    ["an address", { ...IDEA, screen: "/sam@example" }],
    ["capitals", { ...IDEA, screen: "/G/:id" }],
    ["a dot", { ...IDEA, screen: "/assets/app.js" }],
    ["a percent escape", { ...IDEA, screen: "/g/%3Aid" }],
    ["no leading slash", { ...IDEA, screen: "g/:id" }],
    ["a trailing slash", { ...IDEA, screen: "/settings/" }],
    ["five segments", { ...IDEA, screen: "/a/b/c/d/e" }],
    ["an empty screen", { ...IDEA, screen: "" }],
    [
      "a screen over 64 characters",
      { ...IDEA, screen: `/${"a".repeat(24)}/${"b".repeat(24)}/cc/dddddddddddd` },
    ],
    ["an empty app version", { ...IDEA, appVersion: "" }],
    ["an app version of 33 characters", { ...IDEA, appVersion: "a".repeat(33) }],
    ["markup as the app version", { ...IDEA, appVersion: "<b>1</b>" }],
    ["an unknown field", { ...IDEA, email: "sam@example.org" }],
  ])("refuses %s with 400 BAD_REQUEST and stores nothing", async (_name, body) => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    const result = await call(h, ada, "POST", "/api/v1/feedback", body);
    expect(result.status).toBe(400);
    expect(code(result.body)).toBe("BAD_REQUEST");
    expect(stored(ada.id)).toEqual([]);
  });

  it("needs a session, this instance's Origin and JSON", async () => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    expect((await h.request("POST", "/api/v1/feedback", IDEA)).status).toBe(401);
    const noOrigin = await h.request("POST", "/api/v1/feedback", IDEA, {
      cookie: ada.cookie,
      origin: null,
    });
    expect(noOrigin.status).toBe(403);
    expect(code(await noOrigin.json())).toBe("BAD_ORIGIN");
    const text = await h.request("POST", "/api/v1/feedback", undefined, {
      cookie: ada.cookie,
      rawBody: "kind=idea&text=hi",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(text.status).toBe(415);
    expect(stored(ada.id)).toEqual([]);
  });

  it("is onboarding-gated: a new account and a re-prompted one get 403 ONBOARDING_REQUIRED (06 §5)", async () => {
    h = createHarness();
    const fresh = await signUp(h, null);
    const refused = await call(h, fresh, "POST", "/api/v1/feedback", IDEA);
    expect(refused.status).toBe(403);
    expect(code(refused.body)).toBe("ONBOARDING_REQUIRED");
    const ada = await signUp(h, "Ada");
    // As after a MIN_AGE rise: the stored confirmation no longer covers the current minimum.
    h.exec("UPDATE users SET age_attested_min_age = NULL WHERE id = ?", ada.id);
    const reprompted = await call(h, ada, "POST", "/api/v1/feedback", IDEA);
    expect(reprompted.status).toBe(403);
    expect(code(reprompted.body)).toBe("ONBOARDING_REQUIRED");
    expect(h.query("SELECT 1 FROM feedback")).toEqual([]);
  });

  it("takes 5 an hour per user, then 429 with nothing stored, and more once the hour has passed", async () => {
    h = createHarness();
    const [ada, bea] = [await signUp(h, "Ada"), await signUp(h, "Bea")];
    for (let i = 0; i < 5; i++) {
      expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    }
    const refused = await call(h, ada, "POST", "/api/v1/feedback", IDEA);
    expect(refused.status).toBe(429);
    expect(code(refused.body)).toBe("RATE_LIMITED");
    expect(stored(ada.id)).toHaveLength(5);
    // Per user: someone else still may.
    expect((await call(h, bea, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    h.advance(2 * HOUR);
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
  });

  it("takes 10 a day per user", async () => {
    h = createHarness({ ...PROD_ENV, LIMIT_FEEDBACK_USER_HOUR: "100" });
    const ada = await signUp(h, "Ada");
    for (let i = 0; i < 10; i++) {
      expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    }
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(429);
    expect(stored(ada.id)).toHaveLength(10);
  });

  it("takes 200 a day across the instance, alerting once, and refused requests don't use it up (A28-S-2)", async () => {
    h = createHarness({ ...PROD_ENV, LIMIT_FEEDBACK_GLOBAL_DAY: "3" });
    const [ada, bea, cy] = [await signUp(h, "Ada"), await signUp(h, "Bea"), await signUp(h, "Cy")];
    // Ada's sixth in the hour is refused by her own limit and doesn't count toward the cap.
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    expect((await call(h, bea, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    h.exec("UPDATE rate_limits SET count = 99 WHERE key = ?", `FEEDBACK_USER_HOUR:${ada.id}`);
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(429);
    expect((await call(h, cy, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    const alerts = () =>
      h.logs.filter((line) => line["alert"] === "FEEDBACK_GLOBAL_DAY").map((line) => line["level"]);
    expect(alerts()).toEqual([]);
    const over = await call(h, cy, "POST", "/api/v1/feedback", IDEA);
    expect(over.status).toBe(429);
    expect(code(over.body)).toBe("RATE_LIMITED");
    expect((await call(h, bea, "POST", "/api/v1/feedback", IDEA)).status).toBe(429);
    expect(alerts()).toEqual(["error"]);
    expect(h.query("SELECT 1 FROM feedback")).toHaveLength(3);
  });

  it("answers 401 and stores nothing when the account went between the session check and the insert (A28-P-3)", async () => {
    h = createHarness(PROD_ENV, {
      wrapRepos: (repos) => ({ ...repos, feedback: { add: () => Promise.resolve(false) } }),
    });
    const ada = await signUp(h, "Ada");
    const result = await call(h, ada, "POST", "/api/v1/feedback", IDEA);
    expect(result.status).toBe(401);
    expect(code(result.body)).toBe("UNAUTHENTICATED");
  });

  it("refuses a suspended account with 403 SUSPENDED", async () => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    h.exec("UPDATE users SET suspended_at = 1 WHERE id = ?", ada.id);
    const result = await call(h, ada, "POST", "/api/v1/feedback", IDEA);
    expect(result.status).toBe(403);
    expect(code(result.body)).toBe("SUSPENDED");
    expect(stored(ada.id)).toEqual([]);
  });

  it("counts toward the per-user write limit", async () => {
    h = createHarness({ ...PROD_ENV, LIMIT_WRITES_USER_MINUTE: "3" });
    // Signing up wrote once already (its PATCH /api/v1/me).
    const ada = await signUp(h, "Ada");
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(201);
    expect((await call(h, ada, "POST", "/api/v1/feedback", IDEA)).status).toBe(429);
  });

  it("never logs what was written, and no route answers with it", async () => {
    h = createHarness();
    const ada = await signUp(h, "Ada");
    const secret = "my-private-words-4471";
    expect(
      (await call(h, ada, "POST", "/api/v1/feedback", { kind: "bug", text: secret })).status,
    ).toBe(201);
    expect(JSON.stringify(h.logs)).not.toContain(secret);
    expect((await call(h, ada, "GET", "/api/v1/feedback")).status).toBe(404);
  });
});
