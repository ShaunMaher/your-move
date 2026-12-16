import { securityHeaders } from "@your-move/server";
import { describe, expect, it, vi } from "vitest";

import { serveUnmatched } from "./shell.js";

const ORIGIN = "https://play.example.org";

function assets() {
  return {
    fetch: vi.fn<(request: Request) => Promise<Response>>(() =>
      Promise.resolve(new Response("the shell")),
    ),
  };
}

describe("serveUnmatched (03 §9)", () => {
  it.each(["GET", "HEAD"])("answers %s of an app route with the shell", async (method) => {
    const binding = assets();
    const request = new Request(`${ORIGIN}/g/some-game?x=1`, {
      method,
      headers: { "If-None-Match": '"etag"' },
    });
    const response = await serveUnmatched(request, binding, ORIGIN);
    expect(response.status).toBe(200);
    const asked = binding.fetch.mock.calls[0]?.[0];
    expect(asked?.url).toBe(`${ORIGIN}/`);
    expect(asked?.method).toBe(method);
    expect(asked?.headers.get("If-None-Match")).toBe('"etag"');
  });

  it.each([
    ["GET", "/assets/index-gone.js"],
    ["HEAD", "/assets/dictionaries/gone.txt"],
    ["POST", "/g/some-game"],
  ])("answers 404 to %s %s, uncached, without the shell", async (method, path) => {
    const binding = assets();
    const response = await serveUnmatched(
      new Request(`${ORIGIN}${path}`, { method }),
      binding,
      ORIGIN,
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    for (const [name, value] of Object.entries(securityHeaders({ hsts: true, turnstile: false }))) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it("sends no HSTS in local development", async () => {
    const request = new Request("http://localhost:8787/assets/gone.js");
    const response = await serveUnmatched(request, assets(), "http://localhost:8787");
    expect(response.headers.has("Strict-Transport-Security")).toBe(false);
  });
});
