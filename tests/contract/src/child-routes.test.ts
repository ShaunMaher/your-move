/**
 * The route table's Child column (docs/spec/05-api.md §Token scopes, 06 §9.5, alpha A32): every
 * route registered by **both runtime builds' compositions** (the Node app with its static routes,
 * and the Worker's), called with a child profile's session seeded through the repositories (A32
 * creates no child through the API). With `CHILD_PROFILES` on, the routes listed below answer
 * anything but `403 CHILD_NOT_ALLOWED` and every other authenticated route answers it: deny by
 * default, so a route added later fails here until the Child column and `auth/child-routes.ts`
 * list it. With the setting off, the same session is no session (`401`, 06 §9.1), and the
 * household routes and `GET /api/v1/players/household` are the `404` of an unregistered path
 * (alpha A33, A36). Afterwards,
 * nothing the walk did broke 04 invariant 8.
 *
 * Both compositions run in process over one migrated SQLite platform: what is under test is which
 * routes each build registers and how its router matches them, not the storage driver.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { engines } from "@your-move/game-example/engine";
import { manifest } from "@your-move/game-example/manifest";
import { createNodeApp } from "@your-move/node";
import { createHarness, type Harness, PROD_ENV, T0 } from "@your-move/node/test-harness";
import { type InstalledGame, normaliseAddress, openApiDocument } from "@your-move/server";
import { childInvariantViolations, createSession } from "@your-move/server/testing";
import { workerRuntime } from "@your-move/worker/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const GAMES: readonly InstalledGame[] = [{ manifest, engines, enabledByDefault: true }];

/** The routes no session gates (05 §Token scopes, the public row). */
const PUBLIC = new Set([
  "GET /api/health",
  "GET /api/v1/health",
  "GET /api/v1/config",
  "GET /api/v1/openapi.json",
  "GET /api/v1/games/types/:type/rules",
  "GET /api/v1/games/types/:type/schemas",
  "POST /api/v1/auth/otp/request",
  "POST /api/v1/auth/otp/verify",
  "POST /api/v1/auth/pair",
  "GET /api/v1/email/unsubscribe",
  "POST /api/v1/email/unsubscribe",
]);

/**
 * The Child column as A32 builds it, with A36's games, rematches and household picks, written out
 * here rather than read from the code under test. The WebSocket joins it when it exists.
 */
const CHILD_ALLOWED = new Set([
  "GET /api/v1/me",
  "PATCH /api/v1/me",
  "GET /api/v1/catalog",
  "POST /api/v1/games",
  "GET /api/v1/games",
  "GET /api/v1/games/:id",
  "GET /api/v1/games/:id/history",
  "POST /api/v1/games/:id/preview",
  "POST /api/v1/games/:id/actions",
  "POST /api/v1/games/:id/resign",
  "POST /api/v1/games/:id/seen",
  "POST /api/v1/games/:id/decline",
  "POST /api/v1/games/:id/accept",
  "POST /api/v1/games/:id/start",
  "POST /api/v1/games/:id/cancel",
  "POST /api/v1/games/:id/remove-seat",
  "POST /api/v1/games/:id/rematch",
  "GET /api/v1/players/recent",
  "GET /api/v1/players/household",
  "GET /api/v1/blocks",
  "POST /api/v1/blocks",
  "POST /api/v1/push/subscriptions",
  "DELETE /api/v1/push/subscriptions",
  "POST /api/v1/auth/logout",
]);

/** Signing out ends the session the walk uses, so it goes last. */
const LOGOUT = "POST /api/v1/auth/logout";

type Fetcher = (request: Request) => Response | Promise<Response>;

interface Composition {
  readonly name: string;
  readonly routes: readonly { readonly method: string; readonly path: string }[];
  readonly fetch: Fetcher;
}

/** A household: an onboarded, adult-confirmed adult and their child, with a child session. */
async function seedChild(h: Harness): Promise<{ childId: string; cookie: string }> {
  const repos = h.platform.repos;
  const adultId = crypto.randomUUID();
  const email = normaliseAddress(`${adultId}@example.org`);
  if (email === null) throw new Error("not an address");
  await repos.users.create({
    id: adultId,
    email,
    displayName: "Sam",
    ageAttestedAt: T0,
    ageAttestedMinAge: 13,
    adultAttestedAt: T0,
    adultAttestedAge: 18,
    onboardedAt: T0,
    createdAt: T0,
    updatedAt: T0,
  });
  const childId = crypto.randomUUID();
  await repos.users.create({
    id: childId,
    kind: "child",
    ownerUserId: adultId,
    displayName: "Leo",
    // Notifications on, so the push route reaches its own checks (06 §9.10).
    settings: JSON.stringify({ notifications: true }),
    childConsentAt: T0,
    childConsentVersion: "1",
    onboardedAt: T0,
    createdAt: T0,
    updatedAt: T0,
  });
  return { childId, cookie: `__Host-sid=${await createSession(repos, childId, T0, undefined)}` };
}

/** Both runtimes' route compositions over the harness's platform. */
function compositions(h: Harness, staticRoot: string): Composition[] {
  const node = createNodeApp({
    platform: h.platform,
    games: GAMES,
    staticRoot,
    dictionariesRoot: staticRoot,
  });
  const worker = workerRuntime(h.platform, GAMES, openApiDocument(node, "Test")).app;
  // The Node platform reads the client address from the socket peer (trusted loopback here).
  const env = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => void promise.catch(() => undefined),
    passThroughOnException: () => undefined,
    props: {},
  };
  return [
    { name: "Node", routes: node.routes, fetch: (request) => node.fetch(request, env, ctx) },
    { name: "Worker", routes: worker.routes, fetch: (request) => worker.fetch(request, env, ctx) },
  ];
}

/** The distinct API routes a composition registers, as `METHOD /path`, sign-out last. */
function apiRoutes(composition: Composition): string[] {
  const keys = new Set(
    composition.routes
      .filter((route) => route.method !== "ALL" && route.path.startsWith("/api/"))
      .map((route) => `${route.method} ${route.path}`),
  );
  return [...keys].sort(
    (a, b) => Number(a === LOGOUT) - Number(b === LOGOUT) || a.localeCompare(b),
  );
}

/** Calls one route as the child: path parameters filled in, a JSON body for a write. */
async function call(
  composition: Composition,
  h: Harness,
  key: string,
  cookie: string,
): Promise<{ status: number; code: string | undefined }> {
  const [method = "", template = ""] = key.split(" ");
  const path = template
    .replace(":type", "example")
    .replace(/:[a-zA-Z]+/gu, () => crypto.randomUUID());
  const write = method !== "GET" && method !== "HEAD";
  const response = await composition.fetch(
    new Request(`${h.origin}${path}`, {
      method,
      headers: {
        Cookie: cookie,
        Origin: h.origin,
        "X-Forwarded-For": "203.0.113.9",
        ...(write ? { "Content-Type": "application/json" } : {}),
      },
      ...(write ? { body: "{}" } : {}),
    }),
  );
  let code: string | undefined;
  if (response.headers.get("Content-Type")?.includes("application/json") === true) {
    const body = (await response.json()) as { error?: { code?: string } };
    code = body.error?.code;
  } else {
    await response.body?.cancel();
  }
  return { status: response.status, code };
}

describe.each([
  ["on", { ...PROD_ENV, CHILD_PROFILES: "true" }],
  ["off", PROD_ENV],
] as const)("a child session with CHILD_PROFILES %s", (setting, env) => {
  let h: Harness;
  let staticRoot: string;
  beforeAll(() => {
    h = createHarness(env, { games: GAMES });
    staticRoot = mkdtempSync(join(tmpdir(), "child-routes-static-"));
  });
  afterAll(() => {
    h.close();
    rmSync(staticRoot, { recursive: true, force: true });
  });

  it.each(["Node", "Worker"])("walks every route the %s build registers", async (name) => {
    const composition = compositions(h, staticRoot).find((built) => built.name === name);
    if (composition === undefined) throw new Error(`no ${name} composition`);
    const { cookie } = await seedChild(h);
    const keys = apiRoutes(composition);
    // Every route of the Child column is registered, so none can silently go missing.
    expect([...CHILD_ALLOWED].filter((key) => !keys.includes(key))).toEqual([]);
    const wrong: string[] = [];
    for (const key of keys) {
      const { status, code } = await call(composition, h, key, cookie);
      const answer = `${String(status)} ${code ?? ""}`;
      if (PUBLIC.has(key)) {
        if (status === 401 || code === "CHILD_NOT_ALLOWED") wrong.push(`${key}: ${answer}`);
      } else if (
        setting === "off" &&
        (key.includes(" /api/v1/household/") || key === "GET /api/v1/players/household")
      ) {
        // The household routes are the unregistered 404 to anyone but a managing adult (06 §9.1).
        if (status !== 404 || code !== "NOT_FOUND") wrong.push(`${key}: ${answer}`);
      } else if (setting === "off") {
        // No session at all (06 §9.1).
        if (status !== 401 || code !== "UNAUTHENTICATED") wrong.push(`${key}: ${answer}`);
      } else if (CHILD_ALLOWED.has(key)) {
        if (status === 401 || code === "CHILD_NOT_ALLOWED") wrong.push(`${key}: ${answer}`);
      } else if (status !== 403 || code !== "CHILD_NOT_ALLOWED") {
        wrong.push(`${key}: ${answer}`);
      }
    }
    expect(wrong).toEqual([]);
    // Enough routes were walked for the check to mean something.
    expect(keys.length).toBeGreaterThan(40);
    expect(
      await childInvariantViolations((statement) => Promise.resolve(h.query(statement))),
    ).toEqual([]);
  });

  it("finds the same API routes in both builds", () => {
    const [node, worker] = compositions(h, staticRoot);
    if (node === undefined || worker === undefined) throw new Error("two compositions");
    expect(apiRoutes(worker)).toEqual(apiRoutes(node));
  });
});
