import { describe, expect, it } from "vitest";

import { manifestSchema } from "./load.js";

const VALID = {
  type: "words",
  name: "Words",
  description: "Build crossing words from your tiles on a shared board.",
  icon: "",
  licence: "MIT",
  resources: [],
  hiddenInformation: false,
  players: { min: 2, max: 4 },
  rules: { "1": "Rules." },
};

describe("a manifest's public text (alpha A31, review S-4)", () => {
  it("accepts ordinary text, at the limits", () => {
    expect(manifestSchema.safeParse(VALID).success).toBe(true);
    expect(
      manifestSchema.safeParse({ ...VALID, name: "n".repeat(40), description: "d".repeat(200) })
        .success,
    ).toBe(true);
  });

  it.each([
    ["a name over 40 characters", { name: "n".repeat(41) }],
    ["a description over 200 characters", { description: "d".repeat(201) }],
    ["a newline in the description", { description: "Two\nlines" }],
    ["a NUL in the name", { name: "Wo\u0000rds" }],
    ["a C1 control in the description", { description: "x\u0085y" }],
    ["a right-to-left override in the name", { name: "Wo\u202Ers" }],
    ["a bidirectional isolate in the description", { description: "a\u2067b" }],
    ["an empty name", { name: "" }],
  ])("refuses %s", (_label, patch) => {
    expect(manifestSchema.safeParse({ ...VALID, ...patch }).success).toBe(false);
  });
});
