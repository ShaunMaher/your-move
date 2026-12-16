/**
 * A request that ends early doesn't affect later ones (docs/spec/03-architecture.md §10, W2-S-1):
 * the Worker build in workerd, behind a Worker that ends the isolate's first preview of a word while
 * the word list is loading. That Worker also stands in for the static assets, so the test decides
 * how long the load takes.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { normaliseAddress } from "@your-move/server";
import { createSession } from "@your-move/server/testing";
import { d1Repositories } from "@your-move/worker/d1";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestHarness, type TestHarness } from "wrangler";

import { CONTRACT_SECRETS, CONTRACT_VARS } from "./env.js";

const path = (from: string) => JSON.stringify(fileURLToPath(new URL(from, import.meta.url)));
const WORKER = "../../../apps/worker/dist/";

/** In front of the app; `x-end-early` ends that request once the app has asked for a list. */
const FRONT = `let loads = 0;
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "assets.invalid") {
      loads += 1;
      if (loads === 1) await scheduler.wait(500);
      return env.FILES.fetch(request);
    }
    if (url.pathname === "/loads") return Response.json(loads);
    if (!request.headers.has("x-end-early")) return env.APP.fetch(request);
    const ending = new AbortController();
    const answer = env.APP.fetch(new Request(request, { signal: ending.signal })).then(
      (response) => response,
      () => new Response("ended early", { status: 499 }),
    );
    while (loads === 0) await scheduler.wait(5);
    ending.abort();
    return answer;
  },
};
`;
const FRONT_CONFIG = `name = "front"
main = "front.js"
compatibility_date = "2026-11-01"
[assets]
directory = ${path(`${WORKER}assets`)}
binding = "FILES"
run_worker_first = true
[[services]]
binding = "APP"
service = "app"
`;
const APP_CONFIG = `name = "app"
main = ${path(`${WORKER}worker/index.js`)}
no_bundle = true
compatibility_date = "2026-11-01"
[[d1_databases]]
binding = "DB"
database_name = "app"
database_id = "app"
migrations_dir = ${path("../../../packages/server/migrations")}
[[services]]
binding = "ASSETS"
service = "front"
`;

let harness: TestHarness;
let dir = "";
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "early-end-"));
  writeFileSync(join(dir, "front.js"), FRONT);
  writeFileSync(join(dir, "front.toml"), FRONT_CONFIG);
  writeFileSync(join(dir, "app.toml"), APP_CONFIG);
  harness = createTestHarness({
    root: dir,
    workers: [
      { configPath: "front.toml" },
      { configPath: "app.toml", vars: CONTRACT_VARS, secrets: CONTRACT_SECRETS },
    ],
  });
  await harness.listen();
  await harness.getWorker("app").applyD1Migrations("DB");
}, 60_000);
afterAll(async () => {
  await harness.close();
  rmSync(dir, { recursive: true, force: true });
});

it("answers previews after the request that was loading the word list ended early (W2-S-1)", async () => {
  const env = (await harness.getWorker("app").getEnv()) as {
    DB: Parameters<typeof d1Repositories>[0];
  };
  const repos = d1Repositories(env.DB);
  const now = Date.now();
  const player = async (name: string) => {
    const id = crypto.randomUUID();
    const email = normaliseAddress(`early-end-${id}@example.org`);
    if (email === null) throw new Error("not an address");
    await repos.users.createOrGetByEmail({
      id,
      email,
      displayName: name,
      onboardedAt: now,
      ageAttestedAt: now,
      ageAttestedMinAge: 13,
      createdAt: now,
      updatedAt: now,
    });
    return { id, email, cookie: `__Host-sid=${await createSession(repos, id, now, undefined)}` };
  };
  const [ada, bo] = [await player("Ada"), await player("Bo")];
  const post = async (
    who: { cookie: string },
    to: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await harness.fetch(to, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        Cookie: who.cookie,
        Origin: CONTRACT_VARS.PUBLIC_URL,
        ...headers,
      },
    });
    const text = await response.text();
    return { status: response.status, text };
  };
  interface Started {
    game: {
      id: string;
      version: number;
      toAct: number[];
      players: { seat: number; userId: string }[];
    };
  }
  const created = await post(ada, "/api/v1/games", {
    gameType: "words",
    invitees: [{ email: bo.email }],
  });
  expect(created.status, created.text).toBe(201);
  const { game } = JSON.parse(created.text) as Started;
  const accepted = await post(bo, `/api/v1/games/${game.id}/accept`, {
    expectedVersion: game.version,
  });
  expect(accepted.status, accepted.text).toBe(200);
  const started = (JSON.parse(accepted.text) as Started).game;
  const seat = started.players.find((row) => row.seat === started.toAct[0]);
  const mover = seat?.userId === ada.id ? ada : bo;
  // The list loads before the rules see the play, so one tile, which they always refuse, will do.
  const preview = (headers?: Record<string, string>) =>
    post(
      mover,
      `/api/v1/games/${game.id}/preview`,
      { action: { type: "play", placements: [{ row: 7, col: 7, tile: "a" }] } },
      headers,
    );

  const ended = await preview({ "x-end-early": "1" });
  expect(ended).toEqual({ status: 499, text: "ended early" });
  for (let i = 0; i < 2; i++) {
    const { status, text } = await preview();
    expect(status, text).toBe(400);
  }
  // The second preview loaded the list itself, and the third used that one.
  expect(await (await harness.fetch("/loads")).json()).toBe(2);
}, 30_000);
