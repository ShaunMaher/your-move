import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "./fixtures.js";
import { expectAccessible, freshAddress, signUp } from "./helpers.js";

/** The server's database (playwright.config.ts), read here only to see what was stored. */
function storedFeedback(id: string): Record<string, unknown> | undefined {
  const dir = process.env["E2E_DATA_DIR"];
  if (dir === undefined) throw new Error("E2E_DATA_DIR is not set");
  const db = new DatabaseSync(join(dir, "app.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT kind, text, screen, app_version, user_agent FROM feedback WHERE id = ?")
      .get(id);
  } finally {
    db.close();
  }
}

test("a signed-in player sends an idea from the game list, sees the thanks, and it is stored (alpha A28)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signUp(page, freshAddress(), "Fay");
  // The build's version comes from the worker in control of the page (07 §4).
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await page.getByRole("link", { name: "Send feedback" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Send feedback");
  // The screen it came from is in history state, never the address bar.
  await expect(page).toHaveURL(/\/feedback$/u);
  await page.getByRole("radio", { name: "An idea" }).check();
  const text = `More word lists, please. ${freshAddress().slice(0, 12)}`;
  await page.getByLabel("Your message").fill(text);
  await expect(page.getByText(`${String(text.length)} of 2,000 characters`)).toBeVisible();
  await expectAccessible(page);
  // Nothing wider than a 320 px phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  const answered = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/feedback") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Send" }).click();
  const response = await answered;
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };

  const thanks = page.getByText("Thanks — sent.");
  await expect(thanks).toBeVisible();
  await expect(thanks).toBeFocused();
  await expectAccessible(page);

  const row = storedFeedback(id);
  expect(row).toMatchObject({ kind: "idea", text, screen: "/" });
  expect(row?.["app_version"]).toMatch(/^[0-9a-f]{12}$/u);
  expect(row?.["user_agent"]).toEqual(expect.stringContaining("Mozilla/5.0"));

  // Back goes to where it was opened from.
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hi, Fay");
});
