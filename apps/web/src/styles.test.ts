// @vitest-environment node
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/** The custom properties declared in the first block that follows `selector`. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const found: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/gu)) {
    if (name !== undefined && value !== undefined) found[name] = value;
  }
  return found;
}

describe("the dark theme's tokens (07 §5, A9-P-3)", () => {
  it("are the same under the device setting and under the manual choice", () => {
    const device = tokens(':root:not([data-theme="light"])');
    const manual = tokens(':root[data-theme="dark"]');
    expect(Object.keys(device).length).toBeGreaterThan(5);
    expect(manual).toEqual(device);
  });

  it("override every colour the light theme declares", () => {
    const light = Object.keys(tokens(":root {")).filter((name) => name.startsWith("--color-"));
    expect(Object.keys(tokens(':root[data-theme="dark"]')).sort()).toEqual(light.sort());
  });
});

describe("the game frame's menu button (07 §1, alpha A29)", () => {
  const rule = (selector: string): string => {
    const start = css.indexOf(`\n${selector} {`);
    expect(start, selector).toBeGreaterThanOrEqual(0);
    return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  };

  it("floats at the top right inside the safe area, at least 44 px square", () => {
    const button = rule(".frame-menu");
    expect(button).toContain("position: fixed");
    expect(button).toContain("env(safe-area-inset-top)");
    expect(button).toContain("env(safe-area-inset-right)");
    expect(button).toContain("width: var(--frame-menu)");
    expect(button).toContain("height: var(--frame-menu)");
    expect(rule(".shell.frame")).toContain("--frame-menu: 2.75rem");
  });

  it("is reserved room, so it never covers the first row of the game", () => {
    expect(css).toContain("padding-right: var(--frame-reserve)");
    expect(css).toContain("min-height: 1.9rem");
    expect(rule(".shell.frame")).toMatch(/--frame-reserve: calc\(var\(--frame-menu\) \+ /u);
  });

  it("sits under a dialog's backdrop, so an open dialog covers it (A29-S-4)", () => {
    const z = (selector: string): number =>
      Number(/z-index:\s*(\d+)/u.exec(rule(selector))?.[1] ?? Number.NaN);
    expect(z(".frame-menu")).toBeLessThan(z(".scrim"));
  });

  it("has no header bar left in the frame", () => {
    expect(css).not.toContain(".frame-bar");
  });
});
