import { describe, expect, it } from "vitest";

import { cameFromLanding, FROM_LANDING } from "./landing-entry.js";

describe("cameFromLanding", () => {
  it("recognises the state the landing page pushes", () => {
    expect(cameFromLanding(FROM_LANDING)).toBe(true);
  });

  it.each([null, undefined, "landing", 3, [], {}, { from: "settings" }, { from: 1 }])(
    "is false for %j",
    (state) => {
      expect(cameFromLanding(state)).toBe(false);
    },
  );
});
