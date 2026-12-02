/** How the Child column matches a request to a route (05 §Token scopes, review A32-S-2, A32-P-7). */
import { getMeRoute, listGamesRoute, patchMeRoute } from "@your-move/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { describe, expect, it } from "vitest";

import { honoPath } from "../http/hono-path.js";
import { childMayCall } from "./child-routes.js";

/** An app whose gate answers whether a child may call what the request matched, as JSON. */
function app(register: (app: Hono, gate: MiddlewareHandler) => void): Hono {
  const built = new Hono();
  const gate: MiddlewareHandler = (c) => Promise.resolve(c.json({ allowed: childMayCall(c) }));
  register(built, gate);
  return built;
}

async function allowed(built: Hono, method: string, path: string): Promise<boolean> {
  const response = await built.request(path, { method });
  return ((await response.json()) as { allowed: boolean }).allowed;
}

const ME = honoPath(getMeRoute.path);
const GAMES = honoPath(listGamesRoute.path);

describe("childMayCall", () => {
  it("allows a listed route behind middleware registered for every method", async () => {
    const built = app((hono, gate) => {
      hono.use(ME, gate);
      hono.get(ME, (c) => c.text("me"));
      hono.patch(ME, (c) => c.text("patched"));
    });
    expect(await allowed(built, "GET", getMeRoute.path)).toBe(true);
    expect(await allowed(built, patchMeRoute.method.toUpperCase(), patchMeRoute.path)).toBe(true);
    // DELETE /api/v1/me isn't in the Child column, registered or not.
    expect(await allowed(built, "DELETE", getMeRoute.path)).toBe(false);
  });

  it("allows a listed route behind per-method middleware on the same path", async () => {
    const built = app((hono, gate) => {
      hono.on("GET", GAMES, gate);
      hono.get(GAMES, (c) => c.text("games"));
    });
    expect(await allowed(built, "GET", listGamesRoute.path)).toBe(true);
  });

  it("refuses a listed route behind per-method middleware on a wider pattern", async () => {
    const built = app((hono, gate) => {
      hono.on("GET", "/api/v1/*", gate);
      hono.get(GAMES, (c) => c.text("games"));
    });
    expect(await allowed(built, "GET", listGamesRoute.path)).toBe(false);
  });

  it("refuses HEAD, which Hono answers as GET, even on a listed route", async () => {
    let seen: boolean | undefined;
    const built = new Hono();
    const observe: MiddlewareHandler = async (c, next) => {
      seen = childMayCall(c);
      await next();
    };
    built.use(ME, observe);
    built.get(ME, (c) => c.text("me"));
    await built.request(getMeRoute.path, { method: "HEAD" });
    expect(seen).toBe(false);
    await built.request(getMeRoute.path, { method: "GET" });
    expect(seen).toBe(true);
  });
});
