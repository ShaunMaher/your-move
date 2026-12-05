/**
 * An adult and their child play a paths game to the end (alpha A36, 06 §9.6–§9.9, 07 §1), on the
 * server with `CHILD_PROFILES` on: the adult adds a child and pairs a device for it, creates a
 * paths game picking the child from "Your household" (no address fields or join link once the
 * child is picked), the child accepts the invitation on its device, both place a marker and play
 * tiles, and the adult resigns so the child wins. The child's finished screen offers Rematch, which
 * invites the adult rather than adding them (06 §9.7 rule 2), and the adult takes the child out of
 * that rematch from Settings › Household, where the child's games show their public summary.
 */
import { CHILD_GAME_TEST_TIMEOUT_MS } from "./budgets.js";
import { expect, test } from "./fixtures.js";
import { FAR, refocus } from "./game-steps.js";
import { expectAccessible, freshAddress, signUp } from "./helpers.js";
import { addChild, pairingCode } from "./household-steps.js";
import { isMyTurn, placeMarker, playTile, tilesOnBoard } from "./paths-player.js";
import { CHILDREN_URL } from "./ports.js";

// Phones: the paths board is played by touch.
test.use({ baseURL: CHILDREN_URL, hasTouch: true, isMobile: true });

test("an adult and their child play a paths game to the end, and the adult takes the child out of the rematch", async ({
  page: sam,
  friend: leo,
}) => {
  test.setTimeout(CHILD_GAME_TEST_TIMEOUT_MS);
  const address = freshAddress();
  await signUp(sam, address, "Sam");
  await addChild(sam, address, "Leo");

  // The child's device signs in with a pairing code.
  const pairing = await pairingCode(sam, "Leo");
  await leo.goto("/pair");
  await leo.getByLabel("Pairing code").fill(pairing);
  await leo.getByRole("button", { name: "Sign in" }).click();
  await leo.getByRole("button", { name: "Start playing" }).click();
  await expect(leo.getByRole("heading", { level: 1 })).toHaveText("Hi, Leo");

  // The adult creates a paths game, picking the child from the household.
  await sam.goto("/");
  await sam.getByRole("link", { name: "New game" }).click();
  await sam.getByRole("button", { name: /^Paths/u }).click();
  await expect(sam.getByRole("heading", { name: /options/u })).toBeVisible();
  await sam.getByRole("button", { name: "Next" }).click();
  const household = sam.getByRole("group", { name: "Your household" });
  await household.getByRole("checkbox", { name: "Leo (Sam's)" }).check();
  await expect(sam.getByText("Games with a child profile use picked players only.")).toBeVisible();
  await expect(sam.getByLabel("Their email address")).toHaveCount(0);
  await expect(sam.getByRole("checkbox", { name: /join link/u })).toHaveCount(0);
  await expectAccessible(sam);
  await sam.getByRole("button", { name: "Review" }).click();
  await expect(sam.getByText(/It starts once everyone you picked has accepted\./u)).toBeVisible();
  await sam.getByRole("button", { name: "Create game" }).click();
  await expect(sam.getByRole("heading", { level: 1 })).toHaveText("Paths lobby");

  // The child accepts on its device: always an invitation, never added at once.
  await leo.goto("/");
  const invitations = leo.getByRole("region", { name: /Invitations/u });
  await invitations.getByRole("link", { name: /Paths with Sam/u }).click();
  await expect(leo.getByRole("heading", { level: 1 })).toHaveText("Paths lobby");
  await expect(leo.getByText(/^Sam set this up for you\./u)).toBeVisible();
  await leo.getByRole("button", { name: "Accept" }).click();
  const pages = [sam, leo];
  for (const page of pages) {
    await refocus(page);
    await expect(page.getByRole("region", { name: "Paths board" })).toBeVisible(FAR);
  }

  // Each places a marker in turn, then a few tiles, each seen on both pages.
  const corners = new Map([
    [sam, [0, 0]],
    [leo, [0, 5]],
  ] as const);
  const mover = async () => {
    await expect
      .poll(
        async () => (await Promise.all(pages.map((page) => isMyTurn(page)))).includes(true),
        FAR,
      )
      .toBe(true);
    const index = (await Promise.all(pages.map((page) => isMyTurn(page)))).indexOf(true);
    const page = pages[index];
    if (page === undefined) throw new Error("nobody's turn");
    return page;
  };
  for (let i = 0; i < 2; i += 1) {
    for (const page of pages) await refocus(page);
    const page = await mover();
    const [r, c] = corners.get(page) ?? [0, 0];
    await placeMarker(page, r, c);
    await expect.poll(() => isMyTurn(page), FAR).toBe(false);
  }
  for (let placed = 1; placed <= 4; placed += 1) {
    for (const page of pages) await refocus(page);
    const page = await mover();
    await playTile(page, ["survive", "be eliminated"]);
    for (const other of pages) {
      await refocus(other);
      await expect(tilesOnBoard(other)).toHaveCount(placed, FAR);
    }
    // Rarely, a forced move ends the game early; the resignation below then has nothing to do.
    if ((await page.getByRole("region", { name: "Final result" }).count()) > 0) break;
  }

  // The adult resigns: the child's marker is the last left.
  await refocus(sam);
  if ((await sam.getByRole("region", { name: "Final result" }).count()) === 0) {
    await sam.getByRole("button", { name: "Menu" }).click();
    await sam.getByRole("button", { name: "Resign…" }).click();
    await sam.getByRole("dialog").getByRole("button", { name: "Resign" }).click();
  }
  for (const page of pages) {
    await refocus(page);
    await expect(page.getByRole("region", { name: "Final result" })).toBeVisible(FAR);
  }
  const results = leo.getByRole("region", { name: "Final result" });
  await expect(results.getByText(/^Sam set this up for you\./u)).toBeVisible();
  await expectAccessible(leo);

  // The child's Rematch: a lobby the child created, with the adult invited.
  await results.getByRole("button", { name: "Rematch" }).click();
  await expect(leo.getByRole("heading", { level: 1 })).toHaveText("Paths lobby", FAR);

  // The adult sees the child's games in Household, and takes the child out of the rematch.
  await sam.goto("/settings/household");
  await sam.getByRole("button", { name: "Games" }).click();
  const games = sam.getByRole("dialog", { name: "Leo's games" });
  // The finished game with its public summary; the rematch, where Sam is only invited, has no
  // name for the invitation (05 §Who sees what).
  await expect(games.getByText("Paths with Sam")).toBeVisible();
  await expect(games.getByText("Leo won")).toBeVisible();
  await expect(games.getByText("Paths with Invited player")).toBeVisible();
  await expectAccessible(sam);
  await games.getByRole("button", { name: "Take Leo out of this game" }).click();
  await games.getByRole("button", { name: "Take Leo out", exact: true }).click();
  await expect(games.getByText("Took Leo out of the game.")).toBeVisible();
  await expect(games.getByRole("button", { name: "Take Leo out of this game" })).toHaveCount(0);
  // Leo created the rematch, so taking Leo out cancelled it.
  await expect(games.getByText("Cancelled", { exact: true })).toBeVisible();
});
