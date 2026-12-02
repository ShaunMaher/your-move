/**
 * The signed-out landing page (07 §1, alpha A31): what a visitor sees at `/`, that "Sign in" is
 * in reach on a phone without scrolling, and that the "Fork me" ribbon covers nothing. The e2e
 * server has a placeholder `SOURCE_URL`, so the ribbon is there.
 */
import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures.js";
import {
  codeFrom,
  expectAccessible,
  freshAddress,
  LANDING_HEADING,
  requestCodeFor,
  signUp,
} from "./helpers.js";

test.use({ serviceWorkers: "block" });

const PHONES = [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
  { width: 390, height: 664 },
] as const;

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("no box");
  return found;
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("a visitor sees what it is, the installed games and a way in, and signs in from there", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(LANDING_HEADING);
  await expect(page.getByRole("heading", { level: 2, name: "Games" })).toBeVisible();
  await expect(page.getByText("Words:", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Privacy" })).toBeVisible();
  await expectAccessible(page);

  const ribbon = page.getByRole("link", { name: /Fork me on GitHub/u });
  await expect(ribbon).toHaveAttribute("href", "https://github.com/example/repo");
  await expect(ribbon).toHaveAttribute("target", "_blank");
  await expect(ribbon).toHaveAttribute("rel", "noopener noreferrer");

  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/signin$/u);
  await signUpFrom(page, freshAddress(), request);
});

async function signUpFrom(page: Page, address: string, request: APIRequestContext): Promise<void> {
  await requestCodeFor(page, address);
  await page.getByLabel("Sign-in code").fill(await codeFrom(request, address, 0));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Display name").fill("Lee");
  await page.getByLabel("I'm 13 or older").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hi, Lee");
  await expect(page.getByRole("region", { name: "Your games" })).toBeVisible();
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const phone of PHONES) {
    test(`at ${String(phone.width)} × ${String(phone.height)} in ${colorScheme}: Sign in is in view and the ribbon covers nothing`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize(phone);
      await page.goto("/");
      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveText(LANDING_HEADING);
      const signIn = page.getByRole("button", { name: "Sign in", exact: true });
      const ribbon = page.getByRole("link", { name: /Fork me on GitHub/u });

      const button = await box(signIn);
      expect(button.y).toBeGreaterThanOrEqual(phone.height / 2);
      expect(button.y + button.height).toBeLessThanOrEqual(phone.height);
      expect(button.x).toBeGreaterThanOrEqual(0);
      expect(button.x + button.width).toBeLessThanOrEqual(phone.width);

      // The ribbon's corner is clear of the heading and of the button, and inside the page.
      const corner = await box(ribbon);
      expect(corner.x + corner.width).toBeLessThanOrEqual(phone.width + 0.5);
      expect(overlaps(corner, await box(heading))).toBe(false);
      expect(overlaps(corner, button)).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        phone.width,
      );
      await ribbon.focus();
      await expectAccessible(page);
    });
  }
}

/** Serves the real config with `patch` applied, so a page shows a case the e2e server isn't set to. */
async function withConfig(page: Page, patch: (config: Record<string, unknown>) => void) {
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    const config = (await response.json()) as Record<string, unknown>;
    patch(config);
    await route.fulfill({ response, json: config });
  });
}

test("the longest ribbon label, for Codeberg, fits inside the triangle", async ({ page }) => {
  await withConfig(page, (config) => {
    config["sourceUrl"] = "https://codeberg.org/example/repo";
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  const ribbon = page.getByRole("link", { name: /Fork me on Codeberg/u });
  await expect(ribbon).toBeVisible();
  // The usable chord of the band is about 7.7rem; the label, measured in its own font, is inside it.
  const { width, chord } = await ribbon.locator("span").evaluate((span) => {
    const context = document.createElement("canvas").getContext("2d");
    if (context === null) throw new Error("no canvas");
    const style = getComputedStyle(span);
    context.font = style.font;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return { width: context.measureText(span.textContent).width, chord: 7.7 * rem };
  });
  expect(width).toBeLessThanOrEqual(chord);
  const heading = await box(page.getByRole("heading", { level: 1 }));
  expect(overlaps(await box(ribbon), heading)).toBe(false);
});

test("with a long list of games, Sign in stays pinned while the text scrolls", async ({ page }) => {
  await withConfig(page, (config) => {
    config["games"] = Array.from({ length: 14 }, (_, n) => ({
      type: `game${String(n)}`,
      name: `Game number ${String(n)}`,
      description: "A longer description that wraps onto a second line on a phone.",
    }));
  });
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(signIn).toBeVisible();
  const scrollable = await page.evaluate(
    () => document.documentElement.scrollHeight > window.innerHeight,
  );
  expect(scrollable).toBe(true);
  for (const position of [0, 400, 100000]) {
    await page.evaluate((top) => {
      window.scrollTo(0, top);
    }, position);
    const button = await box(signIn);
    expect(button.y + button.height).toBeLessThanOrEqual(640);
    expect(button.y).toBeGreaterThanOrEqual(320);
  }
});

test("a signed-in person finds the source link in Settings", async ({ page }) => {
  await signUp(page, freshAddress(), "Kim");
  await page.goto("/settings");
  const link = page.getByRole("link", { name: "Source code on GitHub" });
  await expect(link).toHaveAttribute("href", "https://github.com/example/repo");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
});
