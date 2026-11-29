/**
 * The hand-hold rule (alpha A29, 07 §5): the controls in the bottom half of a phone never move
 * between taps, and they are reachable without scrolling. Measured in a real browser, in both of the
 * project's devices:
 *
 * - paths: the hand's tiles, Rotate, Place and the status block keep exactly the same boxes while
 *   tiles are chosen and turned, for the player to act and the one waiting; the hand and both
 *   buttons are inside a 360 × 640 and a 390 × 664 viewport, scrolled to the top, with 2 players
 *   and with 8, in both themes;
 * - words: the rack, the five buttons and the status block keep their boxes while tiles are
 *   placed, recalled and previewed; the rack is one row; the rack and Play are inside 390 × 664.
 *
 * Measurements are printed (`MEASURED ...`), and with `SHOTS_DIR` set the viewport is saved as a
 * screenshot, so a person can look at what was measured.
 */
import type { Locator, Page } from "@playwright/test";

import { EIGHT_PLAYERS_TEST_TIMEOUT_MS, THUMB_LAYOUT_TEST_TIMEOUT_MS } from "./budgets.js";
import { expect, test } from "./fixtures.js";
import {
  createAndAccept,
  FAR,
  isMyTurn as wordsTurn,
  joinFromLink,
  refocus,
  shot,
} from "./game-steps.js";
import { freshAddress, signUp } from "./helpers.js";
import { isMyTurn, placeMarker } from "./paths-player.js";

test.use({ hasTouch: true, isMobile: true });

/** The two phone viewports the rule is measured at (width × height, CSS px). */
const PHONES = [
  { width: 360, height: 640 },
  { width: 390, height: 664 },
] as const;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("a control has no box");
  return box;
}

/** The place of every control the person taps at the bottom of the paths board, and of the block above. */
async function pathsPlaces(page: Page): Promise<Record<string, Box | Box[]>> {
  const hand = await page.locator(".ym-p-hand-tile").all();
  return {
    hand: await Promise.all(hand.map(boxOf)),
    rotate: await boxOf(page.getByRole("button", { name: /Rotate/u })),
    place: await boxOf(page.getByRole("button", { name: "Place", exact: true })),
    status: await boxOf(page.locator(".ym-p-status")),
    board: await boxOf(page.locator(".ym-p-stage")),
  };
}

/** Whether a box is wholly inside the viewport the page is scrolled to the top of. */
async function expectInside(page: Page, name: string, box: Box): Promise<void> {
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    top: window.scrollY,
  }));
  expect(viewport.top, "the page is scrolled to its top").toBe(0);
  expect(box.x, `${name} starts inside`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${name} starts inside`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${name} ends inside`).toBeLessThanOrEqual(viewport.width);
  expect(
    box.y + box.height,
    `${name} ends inside the ${String(viewport.height)} px screen`,
  ).toBeLessThanOrEqual(viewport.height);
}

/** The value, which a measurement that found nothing makes a failure. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("a control that should be there is not");
  return value;
}

function measured(label: string, numbers: Record<string, number>): void {
  console.log(`MEASURED ${label} ${JSON.stringify(numbers)}`);
}

/** The paths board's bottom controls fit the screen; returns how far below them the screen goes on. */
async function expectPathsFits(page: Page, label: string): Promise<void> {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  const places = await pathsPlaces(page);
  const height = await page.evaluate(() => window.innerHeight);
  const hand = places["hand"] as Box[];
  for (const [i, tile] of hand.entries())
    await expectInside(page, `hand tile ${String(i + 1)}`, tile);
  await expectInside(page, "Rotate", places["rotate"] as Box);
  await expectInside(page, "Place", places["place"] as Box);
  const place = places["place"] as Box;
  const board = places["board"] as Box;
  const first = must(hand[0]);
  measured(label, {
    boardWidth: Math.round(board.width),
    boardBottom: Math.round(board.y + board.height),
    handTop: Math.round(first.y),
    placeBottom: Math.round(place.y + place.height),
    spare: Math.round(height - (place.y + place.height)),
    smallestTarget: Math.round(
      Math.min(...hand.map((tile) => Math.min(tile.width, tile.height)), place.height, place.width),
    ),
  });
  // Touch targets stay at 44 CSS px or more (07 §5).
  expect(Math.min(...hand.map((tile) => Math.min(tile.width, tile.height)))).toBeGreaterThanOrEqual(
    44,
  );
  expect(place.height).toBeGreaterThanOrEqual(44);
  expect(board.width / 6, "a square of the board").toBeGreaterThanOrEqual(44);
}

/**
 * Chooses every hand tile in turn and turns each of them, checking after every tap that nothing
 * at the bottom of the board has moved; the status text must have changed on the way, or the test
 * proved nothing.
 */
async function expectPathsStill(page: Page, distinct: number): Promise<void> {
  const before = await pathsPlaces(page);
  const said = new Set<string>([(await page.locator(".ym-p-status").textContent()) ?? ""]);
  const tiles = page.locator(".ym-p-hand-tile");
  const rotate = page.getByRole("button", { name: /Rotate/u });
  const count = await tiles.count();
  for (let i = 0; i < count; i += 1) {
    await tiles.nth(i).tap();
    for (let turn = 0; turn < 4; turn += 1) {
      expect(await pathsPlaces(page)).toEqual(before);
      said.add((await page.locator(".ym-p-status").textContent()) ?? "");
      await rotate.tap();
    }
    expect(await pathsPlaces(page)).toEqual(before);
  }
  expect(
    said.size,
    "the status said different things as tiles were chosen and turned",
  ).toBeGreaterThanOrEqual(distinct);
}

test("paths: the hand and its buttons never move, and fit the screen, for two players", async ({
  page: ann,
  friend: bob,
}) => {
  test.setTimeout(THUMB_LAYOUT_TEST_TIMEOUT_MS);
  const bobAddress = freshAddress();
  await signUp(ann, freshAddress(), "Ann");
  await signUp(bob, bobAddress, "Bob");
  await createAndAccept(ann, bob, bobAddress, "Paths");
  const pages = [ann, bob];
  for (const [i, corner] of [
    [0, 0],
    [0, 5],
  ].entries()) {
    for (const page of pages) await refocus(page);
    await expect
      .poll(
        async () => (await Promise.all(pages.map((page) => isMyTurn(page)))).includes(true),
        FAR,
      )
      .toBe(true);
    const index = (await Promise.all(pages.map((page) => isMyTurn(page)))).indexOf(true);
    const mover = pages[index];
    if (mover === undefined) throw new Error(`nobody places marker ${String(i + 1)}`);
    await placeMarker(mover, corner[0] ?? 0, corner[1] ?? 0);
    await expect.poll(() => isMyTurn(mover), FAR).toBe(false);
  }
  for (const page of pages) {
    await refocus(page);
    await expect(page.getByRole("button", { name: /Rotate/u })).toBeVisible(FAR);
  }

  for (const phone of PHONES) {
    for (const page of pages) await page.setViewportSize(phone);
    for (const [who, page] of [
      ["to act", pages[(await isMyTurn(ann)) ? 0 : 1]],
      ["waiting", pages[(await isMyTurn(ann)) ? 1 : 0]],
    ] as const) {
      if (page === undefined) throw new Error("no page");
      await expectPathsFits(
        page,
        `paths 2 players ${String(phone.width)}x${String(phone.height)} ${who}`,
      );
      // Whoever's turn it is, choosing and turning tiles brings the verdicts and the prompt.
      await expectPathsStill(page, 2);
      await shot(
        page,
        `paths-tile-phase-${String(phone.width)}x${String(phone.height)}-${who.replace(" ", "-")}`,
        false,
      );
    }
  }
  // The dark theme has the same layout, and the same fit.
  const phone = PHONES[0];
  for (const page of pages) await page.setViewportSize(phone);
  await ann.emulateMedia({ colorScheme: "dark" });
  await expectPathsFits(ann, "paths 2 players 360x640 dark");
  await shot(ann, "paths-tile-phase-360x640-dark", false);
  await ann.emulateMedia({ colorScheme: "light" });
});

test("paths: the hand and its buttons fit the screen, and the menu button clears the players, for eight players", async ({
  page: ann,
  friend: bob,
  many,
}) => {
  test.setTimeout(EIGHT_PLAYERS_TEST_TIMEOUT_MS);
  const pages = [ann, bob, ...many];
  expect(pages).toHaveLength(8);
  // One long name, to see the players list cut it rather than wrap or push the controls down.
  const names = ["Ann", "Bob", "Cy", "Di", "Ed", "Bartholomew Longname", "Gus", "Hal"];
  await signUp(ann, freshAddress(), "Ann");
  await ann.getByRole("link", { name: "New game" }).click();
  await ann.getByRole("button", { name: /^Paths/u }).click();
  await ann.getByRole("button", { name: "Next" }).click();
  await ann.getByLabel("Number of players").selectOption("8");
  await ann.getByRole("checkbox", { name: "Add a join link for the open seats" }).check();
  await ann.getByRole("button", { name: "Review" }).click();
  await ann.getByRole("button", { name: "Create game" }).click();
  await expect(ann.getByRole("heading", { level: 1 })).toHaveText("Paths lobby");
  const token = new URL(await ann.getByLabel(/Share this link/u).inputValue()).hash.slice(1);
  for (const [i, page] of pages.slice(1).entries()) {
    await joinFromLink(page, token, names[i + 1] ?? "Player");
  }
  await refocus(ann);
  await expect(ann.getByRole("button", { name: "Start game" })).toBeEnabled(FAR);
  await ann.getByRole("button", { name: "Start game" }).click();
  for (const page of pages) {
    await refocus(page);
    await expect(page.getByRole("region", { name: "Paths board" })).toBeVisible(FAR);
  }

  // Eight markers, each on an edge square of its own, in turn.
  const edges = [
    [0, 0],
    [0, 2],
    [0, 5],
    [2, 5],
    [5, 5],
    [5, 3],
    [5, 0],
    [2, 0],
  ] as const;
  for (const [i, edge] of edges.entries()) {
    for (const page of pages) await refocus(page);
    await expect
      .poll(
        async () => (await Promise.all(pages.map((page) => isMyTurn(page)))).includes(true),
        FAR,
      )
      .toBe(true);
    const mover = pages[(await Promise.all(pages.map((page) => isMyTurn(page)))).indexOf(true)];
    if (mover === undefined) throw new Error(`nobody places marker ${String(i + 1)}`);
    await placeMarker(mover, edge[0], edge[1]);
    await expect.poll(() => isMyTurn(mover), FAR).toBe(false);
  }
  for (const page of pages) {
    await refocus(page);
    await expect(page.getByRole("button", { name: /Rotate/u })).toBeVisible(FAR);
  }

  const acting = pages[(await Promise.all(pages.map((page) => isMyTurn(page)))).indexOf(true)];
  if (acting === undefined) throw new Error("nobody to act");
  for (const phone of PHONES) {
    await acting.setViewportSize(phone);
    await expectPathsFits(acting, `paths 8 players ${String(phone.width)}x${String(phone.height)}`);
    await expectPathsStill(acting, 2);
    // Every player's line is whole on one line, and the menu button covers none of them.
    const button = await boxOf(acting.getByRole("button", { name: "Menu" }));
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
    for (const [i, item] of (await acting.locator(".ym-p-players li").all()).entries()) {
      const place = await boxOf(item);
      expect(place.height, `player ${String(i + 1)} is one line`).toBeLessThan(36);
      const apart = place.x + place.width <= button.x || place.y >= button.y + button.height;
      expect(apart, `player ${String(i + 1)} is clear of the menu button`).toBe(true);
    }
    const stage = await boxOf(acting.locator(".ym-p-stage"));
    expect(stage.y, "the board starts below the menu button").toBeGreaterThanOrEqual(
      button.y + button.height,
    );
    await shot(acting, `paths-8-players-${String(phone.width)}x${String(phone.height)}`, false);
  }
  await acting.setViewportSize(PHONES[0]);
  await acting.emulateMedia({ colorScheme: "dark" });
  await expectPathsFits(acting, "paths 8 players 360x640 dark");
  await shot(acting, "paths-8-players-360x640-dark", false);
  await acting.emulateMedia({ colorScheme: "light" });
});

/** A rack tile's own box, for the tiles of the rack. */
const rackTiles = (page: Page): Locator => page.locator(".ym-w-rack [data-rack-id]");

async function wordsPlaces(page: Page): Promise<Record<string, Box | Box[]>> {
  const buttons = await page.locator(".ym-w-actions button").all();
  return {
    status: await boxOf(page.locator(".ym-w-statusbox")),
    rack: await boxOf(page.locator(".ym-w-rack")),
    buttons: await Promise.all(buttons.map(boxOf)),
  };
}

test("words: the rack and its buttons never move while tiles are placed, and fit the screen", async ({
  page: ann,
  friend: bob,
}) => {
  test.setTimeout(THUMB_LAYOUT_TEST_TIMEOUT_MS);
  const bobAddress = freshAddress();
  await signUp(ann, freshAddress(), "Ann");
  await signUp(bob, bobAddress, "Bob");
  await createAndAccept(ann, bob, bobAddress);
  await refocus(ann);
  await expect(ann.getByRole("region", { name: "Words board" })).toBeVisible(FAR);
  const page = (await wordsTurn(ann)) ? ann : bob;
  await refocus(page);
  await expect(page.getByRole("region", { name: "Words board" })).toBeVisible(FAR);

  for (const phone of PHONES) {
    await page.setViewportSize(phone);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    const before = await wordsPlaces(page);
    const height = phone.height;
    const rack = before["rack"] as Box;
    const buttons = before["buttons"] as Box[];
    const last = must(buttons[buttons.length - 1]);
    // The rack is one row, and with the buttons it is inside the screen.
    const rackRows = new Set(
      (await Promise.all((await rackTiles(page).all()).map(boxOf))).map((b) => b.y),
    );
    expect(rackRows.size, "the rack is one row").toBe(1);
    await expectInside(page, "the rack", rack);
    for (const [i, button] of buttons.entries())
      await expectInside(page, `button ${String(i + 1)}`, button);
    const tiles = await Promise.all((await rackTiles(page).all()).map(boxOf));
    measured(`words ${String(phone.width)}x${String(phone.height)}`, {
      rackTop: Math.round(rack.y),
      rackTile: Math.round(Math.min(...tiles.map((tile) => tile.width))),
      rackTileHeight: Math.round(Math.min(...tiles.map((tile) => tile.height))),
      buttonsBottom: Math.round(last.y + last.height),
      spare: Math.round(height - (last.y + last.height)),
      smallestButton: Math.round(Math.min(...buttons.map((b) => Math.min(b.width, b.height)))),
    });
    expect(Math.min(...tiles.map((tile) => tile.height))).toBeGreaterThanOrEqual(44);
    expect(Math.min(...tiles.map((tile) => tile.width))).toBeGreaterThanOrEqual(40);
    expect(Math.min(...buttons.map((b) => b.height))).toBeGreaterThanOrEqual(44);
    await shot(page, `words-${String(phone.width)}x${String(phone.height)}`, false);

    // Place tiles on the start square and beside it, one after another: the status changes, and the
    // rack and the buttons stay where they are. The word check settles each time before measuring.
    const said = new Set<string>();
    const settled = async (): Promise<void> => {
      await expect(page.locator(".ym-w-status")).not.toContainText("Checking the words", FAR);
      expect(await wordsPlaces(page)).toEqual(before);
      said.add((await page.locator(".ym-w-status").textContent()) ?? "");
    };
    said.add((await page.locator(".ym-w-status").textContent()) ?? "");
    for (const square of [112, 113, 114]) {
      await page.locator("[data-rack-id]").first().click();
      await settled();
      await page.locator("[data-square]").nth(square).click();
      await settled();
    }
    // A tile on the board selected: the rack shows "Return" beside its tiles, in the same row.
    await page.locator("[data-square]").nth(113).click();
    await expect(page.getByRole("button", { name: "Return tile to rack" })).toBeVisible();
    await settled();
    const rowsWithReturn = new Set(
      (await Promise.all((await page.locator(".ym-w-rack button").all()).map(boxOf))).map(
        (b) => b.y,
      ),
    );
    expect(rowsWithReturn.size, "the rack with Return is one row").toBe(1);
    await page.getByRole("button", { name: "Recall" }).click();
    await settled();
    expect(said.size, "the status said different things as tiles were placed").toBeGreaterThan(3);
    await shot(page, `words-${String(phone.width)}x${String(phone.height)}-after`, false);
  }
});
