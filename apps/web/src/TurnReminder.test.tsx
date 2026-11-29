import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetCatalog } from "./catalog.js";
import { GameList } from "./screens/GameList.js";
import {
  CATALOG,
  fakeApi,
  fakePush,
  json,
  ME,
  problem,
  PUSH_KEY,
  removeFakePush,
  summary,
} from "./test-support.js";
import { REMINDER_PAUSE_MS } from "./turn-reminder.js";
import { TurnReminder } from "./TurnReminder.js";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const KEY = "ym.turn-reminder";
const HEADING = /You won't hear when it's your turn/u;
const WITH_NUDGES = { ...ME, settings: { ...ME.settings, emailNudges: true } };

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  removeFakePush();
  forgetCatalog();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window.navigator, "standalone");
});

interface Setup {
  readonly me?: typeof ME;
  readonly pushKey?: string | undefined;
  readonly hasTurn?: boolean;
  readonly routes?: Parameters<typeof fakeApi>[0];
}

function mount({ me = ME, hasTurn = true, routes = {}, ...rest }: Setup = {}) {
  const pushKey = "pushKey" in rest ? rest.pushKey : PUSH_KEY;
  const { api, calls } = fakeApi(routes);
  const onMeChanged = vi.fn();
  const onSessionLost = vi.fn();
  render(
    <>
      <h1 tabIndex={-1}>Hi</h1>
      <TurnReminder
        api={api}
        me={me}
        pushKey={pushKey}
        hasTurn={hasTurn}
        onMeChanged={onMeChanged}
        onSessionLost={onSessionLost}
      />
    </>,
  );
  return { calls, onMeChanged, onSessionLost };
}

const shown = () => screen.findByRole("complementary", { name: HEADING });
/** Lets the push check finish: a macrotask passes, after every promise it started. */
const settled = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const gone = async () => {
  await waitFor(() => {
    expect(screen.queryByRole("complementary")).toBeNull();
  });
};
const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? "null") as unknown;

describe("when the reminder shows", () => {
  it("shows for a turn waiting, no subscription and no email nudges, without taking focus", async () => {
    fakePush();
    mount();
    const region = await shown();
    expect(region.querySelector("h3")?.textContent).toMatch(HEADING);
    expect(screen.getByRole("button", { name: "Turn on notifications" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Email me instead" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  // Each absence is checked after the push check has settled (a macrotask passes, so every
  // promise in `pushState` has run), and against a control: the same setup minus the one condition
  // shows the notice, so the absence can only come from that condition.
  it.each([
    ["there is no turn waiting", { hasTurn: false }, {}],
    ["the account already has email nudges on", { me: WITH_NUDGES }, {}],
    ["the account is not onboarded", { me: { ...ME, needsOnboarding: true } }, {}],
    [
      "this device already has a working subscription",
      {},
      { permission: "granted", subscribedWith: PUSH_KEY } as const,
    ],
  ])("is not shown when %s, and is shown without it", async (_name, setup, push) => {
    const device = fakePush(push);
    const { calls } = mount(setup);
    await settled();
    expect(screen.queryByRole("complementary")).toBeNull();
    if ("subscribedWith" in push) expect(device.pushManager.getSubscription).toHaveBeenCalled();
    expect(calls.filter((call) => call.method === "PATCH")).toEqual([]);
    cleanup();
    removeFakePush();
    fakePush({ permission: "granted" });
    mount();
    await shown();
  });

  it("sends nothing on render", async () => {
    fakePush();
    const { calls } = mount();
    await shown();
    expect(calls).toEqual([]);
  });

  it("shows when permission was granted but there is no subscription for the key", async () => {
    fakePush({ permission: "granted" });
    mount();
    expect(await screen.findByRole("button", { name: "Turn on notifications" })).toBeTruthy();
  });
});

describe("the device branches", () => {
  it("offers Add to Home Screen on iOS Safari outside the Home Screen, instead of push", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(IPHONE_SAFARI);
    Object.defineProperty(window.navigator, "standalone", { value: false, configurable: true });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    mount();
    await shown();
    expect(screen.getByRole("link", { name: "Add to Home Screen" }).getAttribute("href")).toBe(
      "/install",
    );
    expect(screen.queryByRole("button", { name: "Turn on notifications" })).toBeNull();
    expect(screen.getByRole("button", { name: "Email me instead" })).toBeTruthy();
  });

  it("says notifications are blocked, with no push button, when permission is denied", async () => {
    fakePush({ permission: "denied" });
    mount();
    await shown();
    expect(screen.getByText("Notifications are blocked for this site.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on notifications" })).toBeNull();
    expect(screen.getByRole("button", { name: "Email me instead" })).toBeTruthy();
  });

  it("has no push button when the instance has no VAPID key", async () => {
    fakePush();
    mount({ pushKey: undefined });
    await shown();
    expect(screen.queryByRole("button", { name: "Turn on notifications" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Add to Home Screen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Email me instead" })).toBeTruthy();
  });

  it("has no push button in a browser that cannot do push", async () => {
    mount();
    await shown();
    expect(screen.queryByRole("button", { name: "Turn on notifications" })).toBeNull();
    expect(screen.getByRole("button", { name: "Email me instead" })).toBeTruthy();
  });

  it("offers no email button to an account without an email address", async () => {
    fakePush();
    mount({ me: { ...ME, email: null } as unknown as typeof ME });
    await shown();
    expect(screen.queryByRole("button", { name: "Email me instead" })).toBeNull();
    expect(screen.getByRole("button", { name: "Turn on notifications" })).toBeTruthy();
  });
});

describe("turning notifications on", () => {
  it("asks for permission straight from the tap, subscribes, and confirms", async () => {
    const push = fakePush();
    const { calls } = mount({
      routes: { "POST /api/v1/push/subscriptions": new Response(null, { status: 204 }) },
    });
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Turn on notifications" }));
    // Called synchronously in the click handler, before anything was awaited.
    expect(push.requestPermission).toHaveBeenCalledTimes(1);
    await gone();
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      expect.stringContaining("Notifications are on"),
    );
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /api/v1/push/subscriptions",
    ]);
    expect(document.activeElement).toBe(screen.getByRole("status"));
    expect(stored()).toMatchObject({ count: 3 });
  });

  it("switches to the blocked line when the person refuses", async () => {
    fakePush({ answer: "denied" });
    mount();
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Turn on notifications" }));
    expect(await screen.findByText("Notifications are blocked for this site.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on notifications" })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: HEADING }));
    });
  });

  it("stays usable, with an error, when saving the subscription fails", async () => {
    fakePush();
    mount({ routes: { "POST /api/v1/push/subscriptions": problem(500, "INTERNAL") } });
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Turn on notifications" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /couldn't be changed on this device/u,
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Turn on notifications" }).disabled,
    ).toBe(false);
    expect(stored()).toBeNull();
  });

  it("stays quietly as it was when the prompt is dismissed", async () => {
    fakePush({ answer: "default" });
    mount();
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Turn on notifications" }));
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Not now" }).disabled).toBe(
        false,
      );
    });
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("ends the session on a 401", async () => {
    fakePush();
    const { onSessionLost } = mount({
      routes: { "POST /api/v1/push/subscriptions": problem(401, "UNAUTHENTICATED") },
    });
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Turn on notifications" }));
    await waitFor(() => {
      expect(onSessionLost).toHaveBeenCalled();
    });
  });
});

describe("email instead", () => {
  const patched = { ...ME, settings: { ...ME.settings, emailNudges: true } };

  it("saves emailNudges through PATCH /api/v1/me and confirms politely", async () => {
    fakePush();
    const { calls, onMeChanged } = mount({ routes: { "PATCH /api/v1/me": json(patched) } });
    await shown();
    expect(screen.getByText(/at most once a day for each game/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Email me instead" }));
    await gone();
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({
      settings: { emailNudges: true },
    });
    expect(onMeChanged).toHaveBeenCalledWith(patched);
    expect(screen.getByRole("status").textContent).toMatch(/email you/u);
    expect(document.activeElement).toBe(screen.getByRole("status"));
    expect(stored()).toMatchObject({ count: 3 });
  });

  it.each([
    ["a server error", problem(500, "INTERNAL"), /wasn't saved/u],
    ["offline", new Error("down"), /offline/u],
    ["ONBOARDING_REQUIRED", problem(403, "ONBOARDING_REQUIRED"), /wasn't saved/u],
  ])("shows an error and stays usable after %s", async (_name, answer, text) => {
    fakePush();
    const { onMeChanged, calls } = mount({ routes: { "PATCH /api/v1/me": answer } });
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Email me instead" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(text);
    expect(onMeChanged).not.toHaveBeenCalled();
    expect(screen.getByRole("complementary", { name: HEADING })).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Email me instead" }).disabled,
    ).toBe(false);
    expect(stored()).toBeNull();
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  it("ends the session on a 401", async () => {
    fakePush();
    const { onSessionLost } = mount({
      routes: { "PATCH /api/v1/me": problem(401, "UNAUTHENTICATED") },
    });
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Email me instead" }));
    await waitFor(() => {
      expect(onSessionLost).toHaveBeenCalled();
    });
  });
});

describe("dismissal", () => {
  it("hides on Not now, records it, and moves focus to the heading", async () => {
    fakePush();
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    mount();
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await gone();
    expect(stored()).toEqual({ count: 1, last: 1_000 });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("follows the schedule: back after 7 days, gone after the third dismissal", async () => {
    fakePush();
    const now = vi.spyOn(Date, "now");
    const visit = async (at: number, expectShown: boolean) => {
      now.mockReturnValue(at);
      cleanup();
      mount();
      if (expectShown) await shown();
      else {
        await settled();
        expect(screen.queryByRole("complementary")).toBeNull();
      }
    };
    const day = 24 * 60 * 60 * 1000;
    await visit(0, true);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await visit(6 * day, false);
    await visit(REMINDER_PAUSE_MS, true);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(stored()).toEqual({ count: 2, last: REMINDER_PAUSE_MS });
    await visit(REMINDER_PAUSE_MS + 6 * day, false);
    await visit(2 * REMINDER_PAUSE_MS, true);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(stored()).toEqual({ count: 3, last: 2 * REMINDER_PAUSE_MS });
    await visit(100 * day, false);
  });

  it("treats a malformed record as none", async () => {
    fakePush();
    window.localStorage.setItem(KEY, "{nonsense");
    mount();
    await shown();
  });

  it.each([
    ["a non-integer count", { count: 1.5, last: 0 }],
    ["a negative count", { count: -1, last: 0 }],
    ["a time that is not finite", { count: 1, last: null }],
  ])("ignores a record with %s", async (_name, record) => {
    fakePush();
    window.localStorage.setItem(KEY, JSON.stringify(record));
    mount();
    await shown();
  });

  it("counts a dismissal time in the future as elapsed", async () => {
    fakePush();
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    window.localStorage.setItem(KEY, JSON.stringify({ count: 1, last: 5_000_000_000 }));
    mount();
    await shown();
  });

  it("works with storage that throws: shows, and a dismissal holds for the page view", async () => {
    fakePush();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    mount();
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await gone();
  });
});

describe("on the game list", () => {
  const routes = (games: object[]) => ({
    "GET /api/v1/games": json({ games, nextCursor: null }),
    "GET /api/v1/catalog": json(CATALOG),
  });
  const renderList = (games: object[]) => {
    const { api } = fakeApi(routes(games));
    render(
      <GameList
        api={api}
        reminder={{ me: ME, pushKey: PUSH_KEY, onMeChanged: vi.fn() }}
        onSessionLost={vi.fn()}
      />,
    );
  };

  it("shows above the sections when an active game waits for the player", async () => {
    fakePush();
    renderList([summary({ yourTurn: true })]);
    await shown();
    expect(await screen.findByRole("region", { name: /Your turn/u })).toBeTruthy();
  });

  it("does not count a lobby, a finished game or someone else's turn", async () => {
    fakePush();
    renderList([
      summary({ id: "a", status: "lobby", yourTurn: true }),
      summary({ id: "b", status: "finished", yourTurn: true }),
      summary({ id: "c", yourTurn: false }),
    ]);
    await screen.findByRole("region", { name: /Waiting/u });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("complementary", { name: HEADING })).toBeNull();
  });
});
