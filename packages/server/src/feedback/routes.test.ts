import { describe, expect, it } from "vitest";

import { userAgentOf } from "./routes.js";

describe("userAgentOf (04 `feedback.user_agent`, review A28-P-6)", () => {
  it("keeps the first 256 code points, never half a surrogate pair", () => {
    const header = `${"a".repeat(255)}${"\u{1F600}".repeat(3)}`;
    const kept = userAgentOf(header);
    expect(kept).toBe(`${"a".repeat(255)}\u{1F600}`);
    expect(Array.from(kept ?? "")).toHaveLength(256);
    // A lone surrogate would make this throw.
    expect(() => encodeURIComponent(kept ?? "")).not.toThrow();
  });

  it("keeps a short one whole, and none as null", () => {
    expect(userAgentOf("Mozilla/5.0")).toBe("Mozilla/5.0");
    expect(userAgentOf("")).toBeNull();
    expect(userAgentOf(undefined)).toBeNull();
  });
});
