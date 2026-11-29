/**
 * The status block above the rack is a fixed size (07 §5): what it says is bounded, and what
 * doesn't fit is hidden from the eye, not dropped from the live region.
 */
import { describe, expect, it } from "vitest";

import { errorParts, errorText, linesOf, shownCount, STATUS_LINES, wordsLine } from "./text.js";

describe("the score line", () => {
  it("names the first two words and counts the rest", () => {
    expect(wordsLine([{ word: "quiz", score: 40 }])).toBe("QUIZ 40");
    expect(
      wordsLine([
        { word: "quiz", score: 40 },
        { word: "quit", score: 24 },
      ]),
    ).toBe("QUIZ 40, QUIT 24");
    expect(
      wordsLine([
        { word: "a", score: 1 },
        { word: "b", score: 2 },
        { word: "c", score: 3 },
        { word: "d", score: 4 },
      ]),
    ).toBe("A 1, B 2 and 2 more");
  });
});

describe("the refusal's word list", () => {
  it("names as many words as fit three lines, and says there are more", () => {
    const detail = { words: ["aa", "bb", "cc", "dd", "ee"] };
    expect(errorText({ code: "INVALID_WORDS", detail })).toBe(
      "Not in the word list: AA, BB, CC, DD, EE.",
    );
    const long = { words: ["x".repeat(15), "y".repeat(15), "z".repeat(15)] };
    expect(errorText({ code: "INVALID_WORDS", detail: long })).toBe(
      `Not in the word list: ${"X".repeat(15)} and more.`,
    );
    expect(errorText({ code: "INVALID_WORDS", detail: { words: ["aa"] } })).toBe(
      "Not in the word list: AA.",
    );
  });

  it("keeps every error within three lines", () => {
    const longest = errorText({
      code: "INVALID_WORDS",
      detail: { words: ["x".repeat(15), "y".repeat(15), "z".repeat(15), "w"] },
    });
    expect(linesOf(longest)).toBeLessThanOrEqual(3);
    for (const code of ["STALE_GAME", "RATE_LIMITED", "NOT_YOUR_TURN", "GAME_NOT_ACTIVE", "X"]) {
      expect(linesOf(errorText({ code }))).toBeLessThanOrEqual(3);
    }
  });
});

describe("what fits the block", () => {
  it("shows every entry while they fit, in order", () => {
    expect(shownCount(["+24 QUIZ 24", "Checking the words…"])).toBe(2);
    expect(STATUS_LINES).toBe(3);
  });

  it("stops at the first entry that would overflow, and always shows the first", () => {
    const two = "x".repeat(60);
    expect(shownCount([two, "x", "short"])).toBe(2);
    expect(shownCount(["q".repeat(300), "short"])).toBe(1);
  });

  it("counts the lines an error already takes", () => {
    expect(shownCount(["a", "b"], 2)).toBe(1);
    expect(shownCount(["a", "b"], 3)).toBe(0);
  });
});

describe("the refusal's full list (A29-P-11)", () => {
  const words = ["aa", "bb", "cc", "dd", "ee"].map((w) => w.repeat(8));
  const detail = { words };

  it("keeps every word in the full text when the shown text is shortened", () => {
    const { text, full } = errorParts({ code: "INVALID_WORDS", detail });
    expect(text).toContain("and more");
    expect(full).toBe(`Not in the word list: ${words.map((w) => w.toUpperCase()).join(", ")}.`);
  });

  it("has one text when nothing was left out", () => {
    const { text, full } = errorParts({ code: "INVALID_WORDS", detail: { words: ["aa"] } });
    expect(full).toBe(text);
    const other = errorParts({ code: "STALE_GAME" });
    expect(other.full).toBe(other.text);
  });

  it("is what the e2e puts in the block as the longest refusal: two 14-letter words", () => {
    const two = { words: ["w".repeat(14), "w".repeat(14), "w".repeat(14)] };
    const text = errorText({ code: "INVALID_WORDS", detail: two });
    expect(text).toBe(`Not in the word list: ${"W".repeat(14)}, ${"W".repeat(14)} and more.`);
    expect(linesOf(text)).toBeLessThanOrEqual(3);
  });
});
