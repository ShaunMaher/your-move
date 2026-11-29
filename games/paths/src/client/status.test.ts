/**
 * The status block is a fixed size (07 §5), so what it can say is bounded: every message the board
 * can put there fits the block's four lines at 320 px, by the same conservative estimate the board
 * uses to decide what to hide from the eye. The e2e then measures the real block in a browser.
 */
import { describe, expect, it } from "vitest";

import {
  alsoOut,
  briefList,
  errorText,
  hiddenLines,
  linesOf,
  MARKER_PROMPT,
  OFF_TURN,
  PROMPT,
  shortName,
  STATUS_LINES,
  statusNames,
  verdictText,
} from "./text.js";

const LONG = "Bartholomew Longname";
const ERRORS = [
  "SELF_ELIMINATION_AVOIDABLE",
  "NOTCH_OCCUPIED",
  "NOT_IN_HAND",
  "NOT_YOUR_TURN",
  "STALE_GAME",
  "GAME_NOT_ACTIVE",
  "RATE_LIMITED",
  "SOMETHING_ELSE",
];

describe("the names the status block spells out", () => {
  it("cuts a long name, keeps a short one", () => {
    expect(shortName("Ann")).toBe("Ann");
    expect(shortName(LONG)).toBe("Bartholomew…");
    expect(Array.from(shortName(LONG))).toHaveLength(12);
  });

  it("names up to two others and counts the rest", () => {
    expect(briefList([])).toBe("");
    expect(briefList(["Ann", "Bo"])).toBe("Ann and Bo");
    expect(briefList(["Ann", "Bo", "Cy"])).toBe("3 markers");
    expect(alsoOut(["Ann"])).toBe("Ann");
    expect(alsoOut([LONG, LONG])).toBe("2 others");
    expect(briefList([LONG, LONG])).toBe("2 markers");
    expect(alsoOut(["Ann", "Bo", "Cy"])).toBe("3 others");
  });
});

describe("what the status block can say", () => {
  const others = ["", alsoOut(["Ann"]), alsoOut([LONG, LONG]), alsoOut(["A", "B", "C", "D"])];
  const verdicts = [true, false].flatMap((eliminatesYou) =>
    [true, false].flatMap((blocked) =>
      [true, false].flatMap((avoid) =>
        others.map((tail) => verdictText({ eliminatesYou, blocked, avoid, others: tail })),
      ),
    ),
  );

  it("keeps every verdict to three lines, and a warning in words, not colour", () => {
    for (const text of verdicts) expect(linesOf(text)).toBeLessThanOrEqual(3);
    expect(
      verdictText({ eliminatesYou: true, blocked: false, avoid: false, others: "" }),
    ).toContain("Warning");
    expect(
      verdictText({ eliminatesYou: true, blocked: true, avoid: true, others: "Ann" }),
    ).toContain("Warning");
  });

  it("keeps a verdict and the off-turn line, together, within the block", () => {
    for (const text of verdicts) {
      expect(linesOf(OFF_TURN) + linesOf(text)).toBeLessThanOrEqual(STATUS_LINES);
    }
  });

  it("keeps every error to two lines and the prompts to two", () => {
    expect(linesOf(PROMPT)).toBeLessThanOrEqual(2);
    expect(linesOf(MARKER_PROMPT)).toBeLessThanOrEqual(2);
    expect(linesOf(OFF_TURN)).toBe(1);
    for (const code of ERRORS) {
      expect(linesOf(errorText({ code }))).toBeLessThanOrEqual(2);
    }
  });
});

describe("what the block hides from the eye", () => {
  const line = (rank: number, text: string) => ({ rank, text });

  it("hides nothing that fits", () => {
    expect(hiddenLines([line(0, "short"), line(1, "also short")]).size).toBe(0);
  });

  it("hides the least important lines first, however they are ordered in the page", () => {
    const note = line(4, "x".repeat(70));
    const verdict = line(2, "y".repeat(70));
    const error = line(0, "z".repeat(34));
    // 1 + 3 lines fit; the note, ranked last, is what goes.
    const hidden = hiddenLines([note, verdict, error]);
    expect([...hidden]).toEqual([note]);
  });

  it("always shows the most important line, however long", () => {
    const long = line(0, "q".repeat(300));
    const next = line(1, "r");
    expect([...hiddenLines([long, next])]).toEqual([next]);
  });
});

describe("the names the status block uses (A29-S-1)", () => {
  const game = (names: readonly string[]) =>
    ({
      players: names.map((displayName, seat) => ({ seat, displayName })),
    }) as unknown as Parameters<typeof statusNames>[0];

  it("cuts by grapheme, not by code unit", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect(shortName(family.repeat(12))).toBe(family.repeat(12));
    expect(shortName(family.repeat(13))).toBe(`${family.repeat(11)}…`);
  });

  it("tells two names that start alike apart after the cut, by the marker's look", () => {
    const names = statusNames(game(["Bartholomew Alpha", "Bartholomew Beta", "Ann"]), 3);
    expect(names[0]).toBe("Bartholomew… (blue circle)");
    expect(names[1]).toBe("Bartholomew… (orange square)");
    expect(names[2]).toBe("Ann");
  });

  it("tells two identical names apart too", () => {
    const names = statusNames(game(["Ann", "Ann"]), 2);
    expect(names).toEqual(["Ann (blue circle)", "Ann (orange square)"]);
  });
});
