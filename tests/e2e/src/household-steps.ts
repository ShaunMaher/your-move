/**
 * Settings › Household steps the child-profile specs share (alpha A34, A36; 06 §9.2, §9.4): the
 * adult's age confirmation and a child added with its consent and the emailed code, then a
 * pairing code for that child.
 */
import type { Page } from "@playwright/test";

import { expect } from "./fixtures.js";
import { emailTo } from "./helpers.js";

/** On Settings › Household: confirms the adult's age and adds a child called `name`. */
export async function addChild(adult: Page, address: string, name: string): Promise<void> {
  await adult.goto("/settings/household");
  await adult.getByLabel("I'm 18 or older").check();
  await adult.getByRole("button", { name: "Confirm" }).click();
  await adult.getByRole("button", { name: "Add a child" }).click();
  const add = adult.getByRole("dialog", { name: "Add a child" });
  await add.getByLabel("Your child's name").fill(name);
  await add.getByRole("button", { name: "Continue" }).click();
  await add.getByRole("checkbox").check();
  await add.getByRole("button", { name: `Add ${name}` }).click();
  const household = await emailTo(adult.request, address, /^Your code to add a child/u);
  const code = /is: (\d{4} \d{4})/u.exec(household.text)?.[1]?.replace(" ", "") ?? "";
  await add.getByLabel("Code from your email").fill(code);
  await add.getByRole("button", { name: `Add ${name}` }).click();
  await expect(adult.getByRole("heading", { name, level: 3 })).toBeVisible();
}

/** Opens **Sign in a device** for the child and reads the pairing code it shows. */
export async function pairingCode(adult: Page, name: string): Promise<string> {
  await adult.getByRole("button", { name: "Sign in a device" }).click();
  const shown = adult
    .getByRole("dialog", { name: `Sign in a device for ${name}` })
    .locator(".pairing-code");
  await expect(shown).toHaveText(/^[0-9A-Z]{5} [0-9A-Z]{5}$/u);
  return ((await shown.textContent()) ?? "").replace(" ", "");
}
