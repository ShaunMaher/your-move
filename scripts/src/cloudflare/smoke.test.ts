import { securityHeaders } from "@your-move/server";
import { describe, expect, it, vi } from "vitest";

import { BUILD_ID_PATH, STATIC_HEADERS } from "./build.js";
import { smoke } from "./smoke.js";

const ORIGIN = "https://beta.example.org";

type Answers = Record<string, { status?: number; type?: string; body?: string; headers?: object }>;

const json = (body: object, status = 200) => ({
  status,
  type: "application/json",
  body: JSON.stringify(body),
  headers: { "Cache-Control": "no-store" },
});

const DEPLOYED: Answers = {
  [BUILD_ID_PATH]: { body: "this build\n" },
  "/": { type: "text/html; charset=utf-8", body: "<html>" },
  "/api/health": json({ ok: true }),
  "/api/v1/config": json({ appName: "Games" }),
  "/api/v1/me": json({ error: { code: "UNAUTHENTICATED" } }, 401),
  "/manifest.webmanifest": { type: "application/manifest+json", body: '{"name":"Games"}' },
  "/assets/missing.js": { status: 404 },
};

/** A deployment that answers each round with the next of `rounds`, then keeps to the last. */
function run(...rounds: Answers[]) {
  let round = 0;
  let time = 0;
  const sleep = vi.fn((ms: number) => {
    round++;
    time += ms;
    return Promise.resolve();
  });
  const lines: string[] = [];
  const result = smoke({
    origin: ORIGIN,
    buildId: "this build",
    fetch: (input) => {
      const answer = rounds[Math.min(round, rounds.length - 1)]?.[(input as URL).pathname];
      if (answer === undefined) {
        const cause = { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND beta.example.org" };
        return Promise.reject(new TypeError("fetch failed", { cause }));
      }
      return Promise.resolve(
        new Response(answer.body ?? "", {
          status: answer.status ?? 200,
          headers: {
            ...securityHeaders(STATIC_HEADERS),
            "Content-Type": answer.type ?? "text/plain",
            ...answer.headers,
          },
        }),
      );
    },
    sleep,
    log: (line) => lines.push(line),
    rounds: 2,
    delayMs: 1000,
    limitMs: 5000,
    now: () => time,
  });
  return { result, sleep, lines };
}

describe("smoke", () => {
  it("passes after enough good rounds in a row", async () => {
    const { result, sleep } = run(DEPLOYED);
    await result;
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  // Only the Worker differs: every path answers as it should, but for the build id.
  const PREVIOUS = { ...DEPLOYED, [BUILD_ID_PATH]: { body: "last build" } };

  it("waits for a deploy that is still arriving", async () => {
    const { result, sleep } = run({}, PREVIOUS, DEPLOYED);
    await result;
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("starts counting again when a round meets the version before", async () => {
    const { result, sleep } = run(DEPLOYED, PREVIOUS, DEPLOYED);
    await result;
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("never passes against the previous deployment", async () => {
    await expect(run(PREVIOUS).result).rejects.toThrow(/build-id\.txt is another build's/u);
  });

  it("gives up after a bounded time, never naming the hostname", async () => {
    const { result, sleep, lines } = run({});
    const error = await result.catch((thrown: unknown) => (thrown as Error).message);
    expect(error).toContain("/api/health no answer (ENOTFOUND)");
    expect(error).toContain("run pnpm cf:smoke later");
    expect(sleep).toHaveBeenCalledTimes(5);
    expect(String(error) + lines.join("\n")).not.toContain("beta.example.org");
  });

  it.each<[string, Answers[string], RegExp]>([
    [BUILD_ID_PATH, { body: "last build" }, /another build's/u],
    ["/", { type: "application/json" }, /isn't text\/html/u],
    ["/", { type: "text/html", headers: { "X-Content-Type-Options": "" } }, /X-Content-Type/u],
    ["/api/health", json({ ok: false }), /isn't healthy/u],
    ["/api/health", { ...json({ ok: true }), headers: {} }, /no-store/u],
    ["/api/v1/config", json({ error: { code: "INTERNAL" } }, 500), /answered 500, not 200/u],
    ["/api/v1/config", { ...json({}), body: "nonsense" }, /has no appName/u],
    // The database doesn't answer.
    ["/api/v1/me", json({ error: { code: "INTERNAL" } }, 500), /answered 500, not 401/u],
    ["/manifest.webmanifest", { type: "application/manifest+json" }, /has no name/u],
    // F-18: the shell in place of a missing asset.
    ["/assets/missing.js", { status: 200, type: "text/html" }, /answered 200, not 404/u],
  ])("fails on %s answering %j", async (path, answer, problem) => {
    await expect(run({ ...DEPLOYED, [path]: answer }).result).rejects.toThrow(problem);
  });
});
