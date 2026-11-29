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
import { createPairsGame, signUpFromLink } from "./pairs-player.js";
import { isMyTurn, placeMarker } from "./paths-player.js";

// Blocked, so the words test can route the game's requests to show the frame's notice (a page a
// service worker controls has requests Playwright can't route; see no-play.spec.ts).
test.use({ hasTouch: true, isMobile: true, serviceWorkers: "block" });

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

/**
 * A control's box in the page's own coordinates, so a page that scrolls to bring a tapped control
 * into view (a viewport too short to hold everything) doesn't read as the control having moved.
 */
async function pageBoxOf(page: Page, locator: Locator): Promise<Box> {
  const box = await boxOf(locator);
  const top = await page.evaluate(() => window.scrollY);
  return { ...box, y: box.y + top };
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
 * at the bottom of the board has moved. That the taps really did something is checked from the
 * hand itself, which does not depend on the deal: the tapped tile is the pressed one, each turn
 * changes its name (its rotation), and the status block says something while a tile is chosen.
 * (Whether the words differ is the deal's business: some deals give every tile and turn the same
 * verdict.)
 */
async function expectPathsStill(page: Page): Promise<void> {
  const before = await pathsPlaces(page);
  const tiles = page.locator(".ym-p-hand-tile");
  const rotate = page.getByRole("button", { name: /Rotate/u });
  const count = await tiles.count();
  expect(count, "a hand to choose from").toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const tile = tiles.nth(i);
    await tile.tap();
    await expect(tile, "the tapped tile is chosen").toHaveAttribute("aria-pressed", "true");
    const names = new Set<string>();
    for (let turn = 0; turn < 4; turn += 1) {
      expect(await pathsPlaces(page)).toEqual(before);
      names.add((await tile.getAttribute("aria-label")) ?? "");
      expect(
        ((await page.locator(".ym-p-status").textContent()) ?? "").trim(),
        "the status says something while a tile is chosen",
      ).not.toBe("");
      await rotate.tap();
    }
    expect(names.size, "each turn changed the tile's rotation").toBe(4);
    expect(await pathsPlaces(page)).toEqual(before);
  }
}

/** Whether the menu button covers none of the boxes, at the page's top. */
async function expectClearOfMenu(
  page: Page,
  name: string,
  items: Locator,
  /** A full-width block: only its text, inside its padding, has to be clear (the frame's notice). */
  contentOnly = false,
): Promise<void> {
  const button = await boxOf(page.getByRole("button", { name: "Menu" }));
  expect(button.width).toBeGreaterThanOrEqual(44);
  expect(button.height).toBeGreaterThanOrEqual(44);
  for (const [i, item] of (await items.all()).entries()) {
    const outer = await boxOf(item);
    const padRight = contentOnly
      ? await item.evaluate((node) => Number.parseFloat(getComputedStyle(node).paddingRight))
      : 0;
    const place = { ...outer, width: outer.width - padRight };
    const apart =
      place.x + place.width <= button.x + 0.5 ||
      place.y >= button.y + button.height - 0.5 ||
      place.x >= button.x + button.width ||
      place.y + place.height <= button.y;
    expect(apart, `${name} ${String(i + 1)} is clear of the menu button`).toBe(true);
  }
}

interface Injected {
  /** What the board says in its alert, if it has one (words). */
  readonly alert?: string;
  /** What it says in its live status, in order; `hidden` ones are visually hidden, as the board does. */
  readonly lines: readonly { readonly text: string; readonly hidden?: boolean }[];
}

/**
 * Puts the longest real messages into the page's fixed status block, as the board itself would
 * draw them, one case after another, and checks that each fits the block: its content is no taller
 * than the block (nothing is clipped or runs out of it). Synthetic: it proves the block holds the
 * text, not that the board chooses it (the unit tests prove that).
 */
async function expectBlockHolds(
  page: Page,
  block: string,
  status: string,
  cases: readonly Injected[],
  /** The class of the block's alert element, for a board that has one (words). */
  alertClass?: string,
): Promise<void> {
  const results = await page.evaluate(
    ({ block: blockSelector, status: statusSelector, alertClass: alert, cases: all }) => {
      const box = document.querySelector<HTMLElement>(blockSelector);
      const live = document.querySelector<HTMLElement>(statusSelector);
      if (box === null || live === null) throw new Error("no status block");
      const out: { text: string; scroll: number; client: number; lowest: number }[] = [];
      for (const one of all) {
        if (alert !== undefined) {
          box.querySelectorAll(`.${alert}`).forEach((node) => {
            node.remove();
          });
        }
        live.replaceChildren();
        if (one.alert !== undefined && alert !== undefined) {
          const p = document.createElement("p");
          p.className = alert;
          p.textContent = one.alert;
          box.prepend(p);
        }
        for (const line of one.lines) {
          const span = document.createElement("span");
          span.textContent = line.text;
          span.className = line.hidden === true ? "ym-w-vh ym-p-vh" : "";
          live.append(span);
        }
        const top = box.getBoundingClientRect().top;
        const visible = [
          ...box.querySelectorAll<HTMLElement>(
            `${alert === undefined ? "" : `.${alert}, `}${statusSelector} > span`,
          ),
        ]
          .filter((node) => !node.className.includes("-vh"))
          .map((node) => node.getBoundingClientRect().bottom - top);
        out.push({
          text: (one.alert ?? one.lines[0]?.text ?? "").slice(0, 40),
          scroll: box.scrollHeight,
          client: box.clientHeight,
          lowest: Math.max(0, ...visible),
        });
      }
      return out;
    },
    { block, status, alertClass, cases },
  );
  for (const result of results) {
    expect(result.scroll, `"${result.text}" fits the block`).toBeLessThanOrEqual(result.client);
    expect(result.lowest, `"${result.text}" ends inside the block`).toBeLessThanOrEqual(
      result.client + 0.5,
    );
  }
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
      // Whoever's turn it is, choosing and turning tiles moves nothing at the bottom.
      await expectPathsStill(page);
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
    await expectPathsStill(acting);
    // Every player's line is whole on one line, and the menu button covers none of them.
    for (const item of await acting.locator(".ym-p-players li").all()) {
      expect((await boxOf(item)).height, "a player is one line").toBeLessThan(36);
    }
    await expectClearOfMenu(acting, "player", acting.locator(".ym-p-players li"));
    const button = await boxOf(acting.getByRole("button", { name: "Menu" }));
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

  // At 320 px, the narrowest phone, only the clearance is required (the hand needs scrolling to
  // reach there, 07 §5): the eight players clear the button, and the status block holds the longest
  // messages with long names in them.
  await acting.setViewportSize({ width: 320, height: 568 });
  await acting.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await expectClearOfMenu(acting, "player", acting.locator(".ym-p-players li"));
  await shot(acting, "paths-8-players-320x568", false);
  const wide = "WWWWWWWWWWW… (orange square)";
  await expectBlockHolds(acting, ".ym-p-status", ".ym-p-status", [
    {
      lines: [
        { text: "Not your turn. Board may change." },
        {
          text: "Warning: you'd be out. Every choice does the same, so you must play one. Also out: WWWWWWWWWW and WW.",
        },
      ],
    },
    {
      lines: [
        { text: "Not your turn. Board may change." },
        {
          text: "Warning: you'd be out. Another tile or turn keeps you in, so you can't play this one.",
        },
      ],
    },
    {
      lines: [
        {
          text: "Warning: you'd be out. Another tile or turn keeps you in, so you can't play this one.",
        },
        { text: "Another marker is already on that notch. Pick a different one.", hidden: true },
      ],
    },
    {
      lines: [
        {
          text: "Warning: your marker would run off the board and you'd be out. Also out: 3 others.",
        },
        { text: "Too many requests. Wait a moment and try again." },
      ],
    },
    { lines: [{ text: "The game moved on while you were choosing. The board is refreshing." }] },
    {
      lines: [{ text: `${wide} placed a tile. 3 markers crashed. 3 markers ran off the board.` }],
    },
    {
      lines: [
        { text: "WWWWWWWWWW placed a tile. 2 markers crashed." },
        { text: "Choose a tile. Tap it again, or press Rotate, to turn it." },
      ],
    },
  ]);
});

/** A rack tile's own box, for the tiles of the rack. */
const rackTiles = (page: Page): Locator => page.locator(".ym-w-rack [data-rack-id]");

/** Where each tile still on the rack is, by its id. */
async function rackSlots(page: Page): Promise<Map<number, Box>> {
  const found = new Map<number, Box>();
  for (const tile of await rackTiles(page).all()) {
    found.set(Number(await tile.getAttribute("data-rack-id")), await pageBoxOf(page, tile));
  }
  return found;
}

async function wordsPlaces(page: Page): Promise<Record<string, Box | Box[]>> {
  const buttons = await page.locator(".ym-w-actions button").all();
  return {
    status: await pageBoxOf(page, page.locator(".ym-w-statusbox")),
    rack: await pageBoxOf(page, page.locator(".ym-w-rack")),
    buttons: await Promise.all(buttons.map((button) => pageBoxOf(page, button))),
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

  // The two phones the rule is required at, and the narrowest one (320 × 568), where the rack's
  // tiles must still be 40 px wide and 44 high but the controls need not fit without scrolling.
  for (const phone of [...PHONES, { width: 320, height: 568 }] as const) {
    const fits = phone.width >= 360;
    const wideEnough = phone.width >= 360 ? 44 : 40;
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
    if (fits) {
      await expectInside(page, "the rack", rack);
      for (const [i, button] of buttons.entries())
        await expectInside(page, `button ${String(i + 1)}`, button);
    }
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
    expect(Math.min(...tiles.map((tile) => tile.width))).toBeGreaterThanOrEqual(wideEnough);
    expect(Math.min(...buttons.map((b) => b.height))).toBeGreaterThanOrEqual(44);
    await shot(page, `words-${String(phone.width)}x${String(phone.height)}`, false);

    // Place tiles on the start square and beside it, one after another: the status changes, and the
    // rack and the buttons stay where they are. The word check settles each time before measuring.
    const said = new Set<string>();
    const slotsBefore = await rackSlots(page);
    const settled = async (): Promise<void> => {
      await expect(page.locator(".ym-w-status")).not.toContainText("Checking the words", FAR);
      expect(await wordsPlaces(page)).toEqual(before);
      // Every tile still on the rack is where it was, as wide as it was: a placed tile leaves its
      // slot empty (A29-P-4), and the tiles are never narrower than the rule says (A29-P-1).
      for (const [id, now] of await rackSlots(page)) {
        expect(now, `rack tile ${String(id)} stays in its slot`).toEqual(slotsBefore.get(id));
        expect(now.width).toBeGreaterThanOrEqual(wideEnough);
      }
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
    const withReturn = await Promise.all(
      (await page.locator(".ym-w-rack button").all()).map(boxOf),
    );
    expect(new Set(withReturn.map((b) => b.y)).size, "the rack with Return is one row").toBe(1);
    expect(
      Math.min(...withReturn.map((b) => b.width)),
      "with Return showing",
    ).toBeGreaterThanOrEqual(wideEnough);
    measured(`words ${String(phone.width)}x${String(phone.height)} with Return`, {
      smallestRackButton: Math.round(Math.min(...withReturn.map((b) => b.width))),
    });
    if (phone.width === 360) await shot(page, "words-360x640-return", false);
    await page.getByRole("button", { name: "Recall" }).click();
    await settled();
    expect(said.size, "the status said different things as tiles were placed").toBeGreaterThan(3);
    await shot(page, `words-${String(phone.width)}x${String(phone.height)}-after`, false);
  }

  // At 320 px: the scores clear the menu button, the frame's notice does too, an open dialog
  // covers the button, and (last) the status block holds the longest messages.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await expectClearOfMenu(page, "score", page.locator(".ym-w-scores li"));
  await page.route(/\/api\/v1\/games\/[^/]+$/u, (route) => route.abort());
  await refocus(page);
  await expect(page.locator(".frame-main > p.turn")).toBeVisible(FAR);
  await expectClearOfMenu(page, "notice", page.locator(".frame-main > p.turn"), true);
  await page.unroute(/\/api\/v1\/games\/[^/]+$/u);
  const menu = page.getByRole("button", { name: "Menu" });
  await menu.click();
  await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
  const covered = await menu.evaluate((button) => {
    const at = button.getBoundingClientRect();
    const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
    return top?.closest(".scrim") !== null && top?.closest(".scrim") !== undefined;
  });
  expect(covered, "an open dialog covers the menu button").toBe(true);
  await page.keyboard.press("Escape");
  // Last, since it rewrites the block's text under the board's feet.
  await expectBlockHolds(
    page,
    ".ym-w-statusbox",
    ".ym-w-status",
    [
      {
        alert:
          "The game moved on while you were choosing. Your tiles are kept; the board is refreshing.",
        lines: [{ text: "Not your turn yet. Tiles you place now are only a plan.", hidden: true }],
      },
      {
        alert: `Not in the word list: ${"W".repeat(15)} and more.`,
        lines: [{ text: "x", hidden: true }],
      },
      { alert: "Not in the word list: MMMMMMMMMM, WWWWWWWWWW and more.", lines: [] },
      // The longest refusal errorText makes (two 14-letter words, 30 characters; a unit test pins it).
      {
        alert: `Not in the word list: ${"W".repeat(14)}, ${"W".repeat(14)} and more.`,
        lines: [{ text: "x", hidden: true }],
      },
      {
        lines: [
          { text: "+999 WWWWWWWWWWWWWWW 999, MMMMMMMMMMMMMMM 999 and 12 more · uses every tile" },
          // Over the block's lines by the board's own count, so the board hides it from the eye.
          { text: "Couldn't check the words now; the server will when you play.", hidden: true },
        ],
      },
      {
        lines: [
          { text: "+99 WWWWWWWWWWWWWWW 99" },
          { text: "Not your turn yet. Tiles you place now are only a plan." },
        ],
      },
    ],
    "ym-w-alert",
  );
});

test("pairs: the menu button clears every player, for six players, at 320 px and up to 575 px, where the list wraps and the page's column still reaches it", async ({
  page: ann,
  friend: bob,
  many,
}) => {
  test.setTimeout(EIGHT_PLAYERS_TEST_TIMEOUT_MS);
  const others = [bob, ...many.slice(0, 4)];
  await signUp(ann, freshAddress(), "Ann");
  const token = await createPairsGame(ann, "4x4", 6);
  for (const [i, page] of others.entries()) {
    await signUpFromLink(page, token, ["Bob", "Cy", "Di", "Ed", "Flo"][i] ?? "Player");
  }
  await refocus(ann);
  await expect(ann.getByRole("button", { name: "Start game" })).toBeEnabled(FAR);
  await ann.getByRole("button", { name: "Start game" }).click();
  await expect(ann.getByRole("region", { name: "Pairs board" })).toBeVisible(FAR);
  await expect(ann.locator(".ym-pr-players li")).toHaveCount(6);
  for (const width of [320, 479, 480, 560, 575]) {
    await ann.setViewportSize({ width, height: 700 });
    await ann.evaluate(() => {
      window.scrollTo(0, 0);
    });
    // Every player, not only the reserve: no chip of any row is under the button.
    await expectClearOfMenu(ann, `player at ${String(width)} px`, ann.locator(".ym-pr-players li"));
    // The reserve itself: the list's padding when it wraps (480 px and up), or the margin of the
    // right-hand cells of the first two rows in two columns.
    const reserved = await ann.evaluate((wide) => {
      const list = document.querySelector(".ym-pr-players");
      if (list === null) return [0];
      if (wide) return [Number.parseFloat(getComputedStyle(list).paddingRight)];
      return [2, 4].map((n) => {
        const cell = document.querySelector(`.ym-pr-players li:nth-child(${String(n)})`);
        return cell === null ? 0 : Number.parseFloat(getComputedStyle(cell).marginRight);
      });
    }, width >= 480);
    for (const one of reserved) {
      expect(one, `the reserve at ${String(width)} px`).toBeGreaterThanOrEqual(36);
    }
  }
});
