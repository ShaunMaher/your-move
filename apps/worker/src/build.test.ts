/**
 * The Worker's build at global scope (docs/spec/09-operations.md §3), with what workerd refuses
 * there refused here too, and what the first request then finds already done. The Worker contract
 * suite (tests/contract) runs the same build in workerd itself.
 */
import openApiDocument from "@your-move/api-client/openapi.json" with { type: "json" };
import { openApiDocument as documentFromRoutes, type OpenApiDocument } from "@your-move/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import installed from "../../../generated/installed.json" with { type: "json" };
import { installedGames as games } from "../../../generated/server-registry.js";
import { buildWorker, type Env, type WorkerBuild } from "./build.js";

const DICTIONARY = {
  id: "enable",
  version: 1,
  name: "Test list",
  description: "For tests.",
  language: "en",
  licence: "Public domain",
  sourceUrl: "https://words.example/list.txt",
  sha256: "0".repeat(64),
  distribution: "public",
  wordCount: 1,
  alphabet: ["a", "b"],
  wordsSha256: "0".repeat(64),
  bytes: 3,
  skipped: { length: 0, characters: 0 },
};

const APP_NAME = 'Tom & "Ana\'s" Games';

const refused = (): never => {
  throw new Error("Disallowed operation called within global scope.");
};

/** Only `new Date(value)`: what reads the clock is refused. */
class StoppedDate extends Date {
  constructor(value?: number) {
    super(value ?? refused());
  }
  static override now = refused;
}

/** Every binding method is I/O. */
const binding = (): object => new Proxy({}, { get: () => refused });

const env = (more: Env = {}): Env => ({
  APP_NAME,
  PUBLIC_URL: "https://play.example.org",
  APP_SECRET: btoa("worker-build-tests-0123456789abcdef"),
  EMAIL_PROVIDER: "resend",
  EMAIL_API_KEY: "worker-build-tests-only",
  EMAIL_FROM: "no-reply@example.org",
  OPERATOR_CONTACT: "ops@example.org",
  DB: binding(),
  ASSETS: binding(),
  ...more,
});

function build(from: Env = env()): { worker: WorkerBuild; lines: string[] } {
  const lines: string[] = [];
  const worker = buildWorker(
    from,
    {
      games,
      installed,
      dictionaryIndex: { dictionaries: [DICTIONARY], globalRemovals: [] },
      openApiDocument: openApiDocument as OpenApiDocument,
    },
    (line) => lines.push(line),
  );
  return { worker, lines };
}

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
const get = (worker: WorkerBuild, path: string) =>
  worker.app.fetch(new Request(`https://play.example.org${path}`), {}, ctx);

describe("buildWorker", () => {
  beforeEach(() => {
    // What workerd refuses at global scope; its clock there reads 1970, so reading it is a mistake.
    vi.stubGlobal("fetch", refused);
    vi.stubGlobal("setTimeout", refused);
    vi.stubGlobal("setInterval", refused);
    vi.spyOn(crypto, "randomUUID").mockImplementation(refused);
    vi.spyOn(crypto, "getRandomValues").mockImplementation(refused);
    vi.stubGlobal("Date", StoppedDate);
  });
  const enterRequest = (): void => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
  afterEach(enterRequest);

  it("needs no I/O, timer, random value or clock", async () => {
    const { worker } = build();
    enterRequest();
    expect((await get(worker, "/api/health")).status).toBe(200);
  });

  it("leaves the first request no route matcher and no OpenAPI document to build", async () => {
    const { worker } = build();
    enterRequest();
    // Hono refuses a new route once its matcher is built.
    expect(() => worker.app.get("/late", (c) => c.text("late"))).toThrow(/already built/u);
    const generate = vi.spyOn(worker.app, "getOpenAPI31Document");
    expect((await get(worker, "/api/health")).status).toBe(200);
    expect((await get(worker, "/api/v1/openapi.json")).status).toBe(200);
    expect(generate).not.toHaveBeenCalled();
  });

  it("serves exactly the document its own routes generate, under this instance's name", async () => {
    const { worker } = build();
    enterRequest();
    const response = await get(worker, "/api/v1/openapi.json");
    expect(response.headers.get("Content-Type")).toBe("application/json");
    const text = await response.text();
    expect(text).toBe(JSON.stringify(documentFromRoutes(worker.app, APP_NAME)));
    expect((JSON.parse(text) as OpenApiDocument).info.title).toBe(`${APP_NAME} API`);
  });

  it("holds what it logs until a request, so the line has a real time", () => {
    const { worker, lines } = build(env({ CHILD_PROFILES: "true" }));
    expect(lines).toEqual([]);
    enterRequest();
    const before = Date.now();
    worker.log.release();
    const logged = lines.map((line) => JSON.parse(line) as { time: string; msg: string });
    expect(logged.map(({ msg }) => msg)).toContain(
      "child profiles are on with the placeholder consent wording",
    );
    for (const { time } of logged) expect(Date.parse(time)).toBeGreaterThanOrEqual(before);
  });

  it.each(["DB", "ASSETS"])("names a missing %s binding", (name) => {
    expect(() => build(env({ [name]: undefined }))).toThrow(
      expect.objectContaining({
        name: "StartupError",
        message: expect.stringContaining(`binding ${name} is missing`) as string,
      }),
    );
  });

  it("refuses a registry that isn't the installed one", () => {
    expect(() =>
      buildWorker(
        env(),
        {
          games: [],
          installed,
          dictionaryIndex: { dictionaries: [], globalRemovals: [] },
          openApiDocument: openApiDocument as OpenApiDocument,
        },
        () => undefined,
      ),
    ).toThrow(/does not match installed\.json/u);
  });
});
