/**
 * Pairing a child's device (alpha A34, 06 §9.4, 07 §1), on the server with `CHILD_PROFILES` on: an
 * adult confirms their age, adds a child profile with the emailed code, and makes a pairing code;
 * a second browser context (the child's device) types it on `/pair`, sees the child notice, and
 * lands on the child's empty game list.
 */
import { expect, test } from "./fixtures.js";
import { emailTo, expectAccessible, freshAddress, signUp } from "./helpers.js";
import { CHILDREN_URL } from "./ports.js";

test.use({ baseURL: CHILDREN_URL });

test("an adult makes a pairing code and the child's device signs in with it", async ({
  page: sam,
  friend: device,
}) => {
  const address = freshAddress();
  await signUp(sam, address, "Sam");

  // Settings › Household: the adult's age, then a child with its consent and the emailed code.
  await sam.goto("/settings/household");
  await sam.getByLabel("I'm 18 or older").check();
  await sam.getByRole("button", { name: "Confirm" }).click();
  await sam.getByRole("button", { name: "Add a child" }).click();
  const add = sam.getByRole("dialog", { name: "Add a child" });
  await add.getByLabel("Your child's name").fill("Leo");
  await add.getByRole("button", { name: "Continue" }).click();
  await add.getByRole("checkbox").check();
  await add.getByRole("button", { name: "Add Leo" }).click();
  const household = await emailTo(sam.request, address, /^Your code to add a child/u);
  const code = /is: (\d{4} \d{4})/u.exec(household.text)?.[1]?.replace(" ", "") ?? "";
  await add.getByLabel("Code from your email").fill(code);
  await add.getByRole("button", { name: "Add Leo" }).click();
  await expect(sam.getByRole("heading", { name: "Leo", level: 3 })).toBeVisible();

  // Sign in a device: inside the window, the code comes at once, in two groups of five.
  await sam.getByRole("button", { name: "Sign in a device" }).click();
  const sheet = sam.getByRole("dialog", { name: "Sign in a device for Leo" });
  const shown = sheet.locator(".pairing-code");
  await expect(shown).toHaveText(/^[0-9A-Z]{5} [0-9A-Z]{5}$/u);
  await expect(sheet).toContainText("The code works for");
  await expectAccessible(sam);
  const pairing = ((await shown.textContent()) ?? "").replace(" ", "");
  expect(sam.url()).not.toContain(pairing);

  // The child's device: from the sign-in screen to /pair, then the notice and the game list.
  await device.goto("/signin");
  await device.getByRole("link", { name: "Signing in a child? Use a pairing code" }).click();
  await expect(device.getByRole("heading", { level: 1 })).toHaveText("Sign in with a pairing code");
  await expectAccessible(device);
  await device.getByLabel("Pairing code").fill(`${pairing.slice(0, 5)} ${pairing.slice(5)}`);
  await device.getByRole("button", { name: "Sign in" }).click();
  await expect(device.getByRole("heading", { level: 1 })).toHaveText("You're signed in");
  await expect(device.getByText(/^Sam set this up for you\. They can see/u)).toBeVisible();
  expect(device.url()).not.toContain(pairing);
  await device.getByRole("button", { name: "Start playing" }).click();
  await expect(device.getByRole("heading", { level: 1 })).toHaveText("Hi, Leo");
  await expect(device.getByText("No games yet.")).toBeVisible();
  await expect(device.getByText(/^Sam set this up for you\./u)).toBeVisible();
  await expect(device.getByRole("link", { name: "New game" })).toHaveCount(0);
  await expectAccessible(device);

  // The adult is told, and sees the device.
  await emailTo(sam.request, address, /^A device was signed in to your/u);
  await sheet.getByRole("button", { name: "Done" }).click();
  await sam.reload();
  await sam.getByRole("button", { name: "Devices (1)" }).click();
  await expect(sam.getByRole("dialog", { name: "Leo's devices" })).toContainText("Signed in");
});
