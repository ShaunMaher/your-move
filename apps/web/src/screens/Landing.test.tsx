import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CONFIG } from "../test-support.js";
import { Landing } from "./Landing.js";

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});
afterEach(cleanup);

describe("the landing page (07 §1, alpha A31)", () => {
  it("says what the instance is, by its configured name, and lists the installed games", () => {
    render(<Landing config={CONFIG} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Family Games");
    expect(document.body.textContent).toContain(
      "Play games with friends, whenever you have a minute",
    );
    expect(document.body.textContent).toContain("Family Games is a place for turn-based games");
    const games = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(games).toContain("Words: Build words on a shared board.");
    expect(games).toContain("Paths: Lay tiles to build a path.");
  });

  it("says who it is for without marketing to children", () => {
    render(<Landing config={{ ...CONFIG, minAge: 16 }} />);
    expect(document.body.textContent).toContain(
      "Family Games is for people aged 16 and over. Children can play on a parent's or carer's account.",
    );
  });

  it("leaves out the games section when none are installed", () => {
    render(<Landing config={{ ...CONFIG, games: [] }} />);
    expect(screen.queryByRole("heading", { name: "Games" })).toBeNull();
  });

  it("claims no more than no ads and no third-party trackers", () => {
    render(<Landing config={CONFIG} />);
    expect(document.body.textContent).toContain("No ads. No third-party trackers.");
    expect(document.body.textContent).not.toMatch(/no tracking/iu);
  });

  it("shows no ribbon for a source URL that is not https", () => {
    render(<Landing config={{ ...CONFIG, sourceUrl: "javascript:alert(1)" }} />);
    expect(screen.queryByRole("link", { name: /fork me/iu })).toBeNull();
  });

  it("links to Privacy and has one Sign in button, which goes to /signin", () => {
    render(<Landing config={CONFIG} />);
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("/privacy");
    expect(screen.queryByRole("button", { name: /sign up/iu })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(window.location.pathname).toBe("/signin");
  });

  it("has no ribbon without a source URL", () => {
    render(<Landing config={CONFIG} />);
    expect(screen.queryByRole("link", { name: /fork me/iu })).toBeNull();
  });

  it("shows the ribbon, opening in a new tab, when there is a source URL", () => {
    render(<Landing config={{ ...CONFIG, sourceUrl: "https://github.com/you/repo" }} />);
    const ribbon = screen.getByRole("link", { name: /Fork me on GitHub/u });
    expect(ribbon.getAttribute("href")).toBe("https://github.com/you/repo");
    expect(ribbon.getAttribute("target")).toBe("_blank");
    expect(ribbon.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("names no host for an unknown one", () => {
    render(<Landing config={{ ...CONFIG, sourceUrl: "https://git.example.org/you/repo" }} />);
    expect(screen.getByRole("link", { name: /^Fork me:/u })).toBeDefined();
  });
});
