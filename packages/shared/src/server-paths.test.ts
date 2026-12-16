import { describe, expect, it } from "vitest";

import { isServerPath } from "./server-paths.js";

describe("isServerPath", () => {
  it.each([
    ["/api", true],
    ["/api/", true],
    ["/api/v1/me", true],
    ["/manifest.webmanifest", true],
    ["/__dev/emails", true],
    ["/apis", false],
    ["/manifest.webmanifest/x", false],
    ["/", false],
    ["/g/some-game", false],
    ["/assets/index.js", false],
  ])("%s → %s", (path, expected) => {
    expect(isServerPath(path)).toBe(expected);
  });
});
