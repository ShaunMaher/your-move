/**
 * Pairing and child mode in the app (07 §1, 06 §9.4, §9.8, §9.9; alpha A34): the sign-in screen's
 * way to `/pair`, the pairing screen (its field, the warning to a signed-in device, one text for
 * every refused code, the child notice), Household's Sign in a device (step-up, the code in two
 * groups with its countdown, Use this device) and devices (also in the reduced Household), the
 * adult's sign-out everywhere with the children's devices, and a child's screens.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../App.js";
import {
  CONFIG,
  envelope,
  fakeApi,
  fakePush,
  json,
  ME,
  problem,
  PUSH_KEY,
  removeFakePush,
  summary,
} from "../test-support.js";
import { timeOfDay } from "../text.js";

const ON = { ...CONFIG, childProfiles: { adultAge: 18 } };
const ADULT = { ...ME, adultAttested: true, managesChildren: true };
const LEO = {
  id: "c1",
  kind: "child" as const,
  email: null,
  displayName: "Leo",
  settings: {
    whoCanAddMe: "nobody" as const,
    emailNudges: false,
    theme: "system" as const,
    notifications: false,
  },
  ageAttested: true,
  needsOnboarding: false,
  isAdmin: false,
  adultAttested: false,
  adultName: "Sam",
};
const NOTICE =
  "Sam set this up for you. They can see which games you play and who you play with. You can only play with people Sam picked. If something feels wrong, tell Sam.";

beforeEach(() => {
  window.history.replaceState(null, "", "/signin");
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type Routes = Parameters<typeof fakeApi>[0];

function app(routes: Routes, config: object = ON) {
  const fake = fakeApi({
    "GET /api/v1/config": json(config),
    "GET /api/v1/me": problem(401, "UNAUTHENTICATED"),
    "GET /api/v1/games": json({ games: [], nextCursor: null }),
    "GET /api/v1/catalog": json({ games: [] }),
    ...routes,
  });
  render(<App api={fake.api} />);
  return fake;
}

function child(over: Record<string, unknown> = {}) {
  return {
    id: "c1",
    displayName: "Leo",
    settings: { notifications: false, theme: "system" },
    consentRequired: false,
    createdAt: 0,
    deviceCount: 2,
    ...over,
  };
}

describe("signing in with a pairing code (07 §1, 06 §9.4)", () => {
  it("is offered from the sign-in screen only while child profiles are on", async () => {
    app({});
    fireEvent.click(
      await screen.findByRole("link", { name: "Signing in a child? Use a pairing code" }),
    );
    await screen.findByRole("heading", { name: "Sign in with a pairing code" });
    expect(window.location.pathname).toBe("/pair");
    cleanup();
    window.history.replaceState(null, "", "/signin");
    app({}, CONFIG);
    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.queryByRole("link", { name: /pairing code/u })).toBeNull();
    // And /pair itself is no page then: signed out, it is the sign-in screen.
    cleanup();
    window.history.replaceState(null, "", "/pair");
    app({}, CONFIG);
    await screen.findByRole("heading", { name: "Sign in" });
  });

  it("has a field that doesn't correct or remember what is typed", async () => {
    window.history.replaceState(null, "", "/pair");
    app({});
    const field = await screen.findByLabelText<HTMLInputElement>("Pairing code");
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.getAttribute("autocapitalize")).toBe("characters");
    expect(field.getAttribute("autocorrect")).toBe("off");
    expect(field.getAttribute("spellcheck")).toBe("false");
    expect(field.getAttribute("inputmode")).toBe("text");
    expect(field.className).toContain("code-input");
  });

  it("signs the child in, clears what the device kept, and shows the notice, then the games", async () => {
    window.history.replaceState(null, "", "/pair");
    window.localStorage.setItem("ym.game.words.u9.g1", "rack");
    let paired = false;
    const { calls } = app({
      "POST /api/v1/auth/pair": () => {
        paired = true;
        return json({
          user: { id: "c1", kind: "child", displayName: "Leo" },
          needsOnboarding: false,
        });
      },
      "GET /api/v1/me": () => (paired ? json(LEO) : problem(401, "UNAUTHENTICATED")),
    });
    fireEvent.change(await screen.findByLabelText("Pairing code"), {
      target: { value: "k7q2m-9xh4p" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "You're signed in" });
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(calls.find((call) => call.path === "/api/v1/auth/pair")?.body).toEqual({
      code: "k7q2m-9xh4p",
    });
    expect(window.localStorage.getItem("ym.game.words.u9.g1")).toBeNull();
    // The code is never in the address bar.
    expect(window.location.href).not.toMatch(/k7q2m|K7Q2M/u);
    fireEvent.click(screen.getByRole("button", { name: "Start playing" }));
    await screen.findByRole("heading", { name: "Hi, Leo" });
    expect(screen.getByText("No games yet. Start one with a friend.")).toBeTruthy();
  });

  it("still shows the notice when the account can't be read back, then starts over", async () => {
    window.history.replaceState(null, "", "/pair");
    let paired = false;
    let reads = 0;
    app({
      "POST /api/v1/auth/pair": () => {
        paired = true;
        return json({
          user: { id: "c1", kind: "child", displayName: "Leo" },
          needsOnboarding: false,
        });
      },
      "GET /api/v1/me": () => {
        if (!paired) return problem(401, "UNAUTHENTICATED");
        reads += 1;
        return reads === 1 ? problem(500, "INTERNAL") : json(LEO);
      },
    });
    fireEvent.change(await screen.findByLabelText("Pairing code"), {
      target: { value: "K7Q2M9XH4P" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "You're signed in" });
    // A stand-in for the adult's name, lower-case mid-sentence (A34 review P-11).
    expect(
      screen.getByText(
        "Your grown-up set this up for you. They can see which games you play and who you play with. You can only play with people your grown-up picked. If something feels wrong, tell your grown-up.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start playing" }));
    await screen.findByRole("heading", { name: "Hi, Leo" });
  });

  it("says the same for every refused code, and something else when limited", async () => {
    window.history.replaceState(null, "", "/pair");
    let answer = problem(400, "INVALID_CODE");
    app({ "POST /api/v1/auth/pair": () => answer });
    const field = await screen.findByLabelText("Pairing code");
    const tryCode = async (value: string, expected: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      await screen.findByText(expected);
    };
    const REFUSED = "That code didn't work. Ask your grown-up for a new one.";
    await tryCode("K7Q2M9XH4P", REFUSED);
    answer = problem(400, "BAD_REQUEST");
    await tryCode("K7Q2M9XH4Q", REFUSED);
    answer = problem(429, "RATE_LIMITED");
    await tryCode(
      "K7Q2M9XH4R",
      "Too many tries from your connection. Please wait a while and try again.",
    );
    await tryCode("K7Q2", "Enter the 10-character code your grown-up has.");
  });

  it("warns a signed-in device whose session it ends, first", async () => {
    window.history.replaceState(null, "", "/pair");
    app({ "GET /api/v1/me": json(ADULT) });
    // With the open-mailbox warning of 06 §9.4 and 08 T36 (A34 review P-3, S-2).
    await screen.findByText(
      "This signs Sam out of this device. If your email is open on this device, sign out of it too: anyone who can read it could sign in as you.",
    );
    expect(screen.queryByLabelText("Pairing code")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByLabelText("Pairing code");
  });

  it("says 'you' to an account that has no name yet (A34 review P-7)", async () => {
    window.history.replaceState(null, "", "/pair");
    app({ "GET /api/v1/me": json({ ...ME, displayName: null, needsOnboarding: true }) });
    await screen.findByText(/^This signs you out of this device\./u);
  });
});

describe("Household: Sign in a device and devices (07 §1, 06 §9.4, §9.9)", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/settings/household");
  });

  it("makes a code after the step-up and shows it in two groups with its countdown", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    const { calls } = app({
      "GET /api/v1/me": json(ADULT),
      "GET /api/v1/household/children": json({ children: [child()] }),
      "POST /api/v1/me/step-up/otp": json({}, 202),
      "POST /api/v1/household/children/c1/pairing-code": (call) => {
        const body = call.body as { stepUpCode?: string };
        if (body.stepUpCode === undefined) return problem(403, "STEP_UP_REQUIRED");
        return json({ code: "K7Q2M9XH4P", expiresAt: Date.UTC(2026, 0, 1) + 600_000 }, 201);
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Sign in a device" }));
    const sheet = await screen.findByRole("dialog", { name: "Sign in a device for Leo" });
    const code = await within(sheet).findByLabelText("Code from your email");
    expect(calls.find((call) => call.path === "/api/v1/me/step-up/otp")?.body).toEqual({
      purpose: "child_pair",
    });
    fireEvent.change(code, { target: { value: "12345678" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Make a code" }));
    await within(sheet).findByText("K7Q2M 9XH4P");
    // The ticking countdown is hidden from screen readers; the live region says once when the
    // code stops working, and doesn't change as it ticks (A34 review P-2).
    const countdown = within(sheet).getByText("The code works for 10:00 more.");
    expect(countdown.getAttribute("aria-hidden")).toBe("true");
    const until = within(sheet).getByText(
      `Works until ${timeOfDay(Date.UTC(2026, 0, 1) + 600_000)}.`,
    );
    expect(until.getAttribute("role")).toBe("status");
    expect(
      within(sheet).getByText(
        "Open Family Games on your child's device (the Home Screen app, if it's installed), tap 'Signing in a child?' and type this code. Nobody else should see it.",
      ),
    ).toBeTruthy();
    expect(
      within(sheet).getByText(/^No app on that device\? Open .*\/pair in its browser\.$/u),
    ).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(within(sheet).getByText("The code works for 8:59 more.")).toBeTruthy();
    expect(until.textContent).toBe(`Works until ${timeOfDay(Date.UTC(2026, 0, 1) + 600_000)}.`);
    act(() => {
      vi.advanceTimersByTime(540_000);
    });
    expect(until.textContent).toBe("This code has expired.");
    expect(within(sheet).getByRole("button", { name: "Make a new code" })).toBeTruthy();
    // The code went nowhere but the sheet: not the address bar, not storage.
    expect(window.location.href).not.toContain("K7Q2M");
    expect(
      Array.from({ length: window.localStorage.length }, (_, index) => {
        const key = window.localStorage.key(index) ?? "";
        return `${key}=${window.localStorage.getItem(key) ?? ""}`;
      }).join(";"),
    ).not.toContain("K7Q2M");
  });

  it("uses this device for the child after saying it signs the adult out", async () => {
    // The other tabs hear of it, once this one follows the child (and doesn't start over).
    const heard = new Promise<unknown>((resolve) => {
      const channel = new BroadcastChannel("session");
      channel.onmessage = (event: MessageEvent) => {
        channel.close();
        resolve(event.data);
      };
    });
    let paired = false;
    app({
      "GET /api/v1/me": () => json(paired ? LEO : ADULT),
      "GET /api/v1/household/children": json({ children: [child()] }),
      "POST /api/v1/household/children/c1/pairing-code": json(
        { code: "K7Q2M9XH4P", expiresAt: Date.now() + 600_000 },
        201,
      ),
      "POST /api/v1/auth/pair": () => {
        paired = true;
        return json({
          user: { id: "c1", kind: "child", displayName: "Leo" },
          needsOnboarding: false,
        });
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Sign in a device" }));
    const sheet = await screen.findByRole("dialog", { name: "Sign in a device for Leo" });
    fireEvent.click(await within(sheet).findByRole("button", { name: "Use this device for Leo" }));
    expect(
      within(sheet).getByText(
        /This signs you out of this device and signs Leo in\..*If your email is open on this device, sign out of it too/u,
      ),
    ).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Sign out and sign Leo in" }));
    const welcome = await screen.findByRole("dialog", { name: "Hi, Leo" });
    expect(within(welcome).getByText(NOTICE)).toBeTruthy();
    fireEvent.click(within(welcome).getByRole("button", { name: "Start playing" }));
    await screen.findByRole("heading", { name: "Hi, Leo" });
    expect(window.location.pathname).toBe("/");
    expect(await heard).toBe("signed-in");
  });

  it("lists the devices and signs one out, then all after confirming", async () => {
    let devices = [
      {
        id: "s1",
        createdAt: Date.UTC(2026, 0, 1),
        lastSeenAt: Date.UTC(2026, 0, 2),
        userAgent:
          "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      },
      {
        id: "s2",
        createdAt: Date.UTC(2026, 0, 1),
        lastSeenAt: Date.UTC(2026, 0, 1),
        userAgent: null,
      },
    ];
    const { calls } = app({
      "GET /api/v1/me": json(ADULT),
      "GET /api/v1/household/children": json({ children: [child()] }),
      "GET /api/v1/household/children/c1/devices": () => json({ devices }),
      "DELETE /api/v1/household/children/c1/devices/s1": () => {
        devices = devices.filter((device) => device.id !== "s1");
        return new Response(null, { status: 204 });
      },
      "DELETE /api/v1/household/children/c1/devices": () => {
        devices = [];
        return new Response(null, { status: 204 });
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Devices (2)" }));
    const sheet = await screen.findByRole("dialog", { name: "Leo's devices" });
    // A short label, not the user agent, also in the button's name (A34 review P-8).
    await within(sheet).findByText("Safari on iPad");
    expect(within(sheet).queryByText(/Mozilla/u)).toBeNull();
    expect(within(sheet).getByText("Unknown device")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Sign Leo out of Safari on iPad" }));
    await within(sheet).findByText("Signed Leo out of Safari on iPad.");
    expect(within(sheet).queryByText("Safari on iPad")).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Sign out everywhere…" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Sign out everywhere" }));
    await within(sheet).findByText("Leo isn't signed in on any device.");
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual([
      "/api/v1/household/children/c1/devices/s1",
      "/api/v1/household/children/c1/devices",
    ]);
  });

  it("offers no Sign in a device while the child's consent needs renewing (A34 review P-13)", async () => {
    app({
      "GET /api/v1/me": json(ADULT),
      "GET /api/v1/household/children": json({ children: [child({ consentRequired: true })] }),
    });
    await screen.findByRole("button", { name: "Devices (2)" });
    expect(screen.queryByRole("button", { name: "Sign in a device" })).toBeNull();
  });

  it("keeps the devices in the reduced Household, without Sign in a device", async () => {
    app(
      {
        "GET /api/v1/me": json({ ...ME, managesChildren: true }),
        "GET /api/v1/household/children": json({ children: [child()] }),
        "GET /api/v1/household/children/c1/devices": json({ devices: [] }),
      },
      CONFIG,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Devices (2)" }));
    await screen.findByText("Leo isn't signed in on any device.");
    expect(screen.queryByRole("button", { name: "Sign in a device" })).toBeNull();
  });
});

describe("sign out everywhere for an adult who manages children (06 §9.9)", () => {
  it("also signs out the children's devices, checked by default", async () => {
    window.history.replaceState(null, "", "/settings");
    const { calls } = app({
      "GET /api/v1/me": json(ADULT),
      "POST /api/v1/auth/logout-all": new Response(null, { status: 204 }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Sign out everywhere…" }));
    const box = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Also sign out your children's devices",
    });
    expect(box.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(calls.find((call) => call.path === "/api/v1/auth/logout-all")?.body).toEqual({
      revokeTokens: true,
      signOutChildren: true,
    });
  });

  it("isn't offered to an adult who manages none", async () => {
    window.history.replaceState(null, "", "/settings");
    const { calls } = app({
      "GET /api/v1/me": json({ ...ME, adultAttested: true }),
      "POST /api/v1/auth/logout-all": new Response(null, { status: 204 }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Sign out everywhere…" }));
    expect(screen.queryByRole("checkbox", { name: /children's devices/u })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(calls.find((call) => call.path === "/api/v1/auth/logout-all")?.body).toEqual({
      revokeTokens: true,
    });
  });
});

describe("child mode (07 §1, 06 §9.8)", () => {
  it("shows the notice line on the game list and New game (alpha A36), but no feedback or reminder", async () => {
    window.history.replaceState(null, "", "/");
    app({ "GET /api/v1/me": json(LEO) });
    await screen.findByRole("heading", { name: "Hi, Leo" });
    expect(screen.getByText(/^Sam set this up for you\./u)).toBeTruthy();
    expect(screen.getByRole("link", { name: "New game" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Send feedback" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About your account" }));
    const about = await screen.findByRole("dialog", { name: "About your account" });
    expect(within(about).getByText(NOTICE)).toBeTruthy();
  });

  it("shows no turn reminder, where an adult in the same place gets one", async () => {
    const config = { ...ON, vapidPublicKey: PUSH_KEY };
    const routes = (me: object) => ({
      "GET /api/v1/me": json(me),
      "GET /api/v1/games": json({ games: [summary()], nextCursor: null }),
    });
    try {
      fakePush();
      window.history.replaceState(null, "", "/");
      app(routes(LEO), config);
      await screen.findByRole("heading", { name: "Hi, Leo" });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.queryByRole("complementary")).toBeNull();
      cleanup();
      window.history.replaceState(null, "", "/");
      app(routes(ME), config);
      await screen.findByRole("complementary", { name: /You won't hear when it's your turn/u });
    } finally {
      removeFakePush();
    }
  });

  it("carries the notice in the lobby", async () => {
    window.history.replaceState(null, "", "/g/g1");
    const game = envelope({ id: "g1", status: "lobby" });
    app({
      "GET /api/v1/me": json(LEO),
      "GET /api/v1/games/g1": json({ game, view: null }),
    });
    await screen.findByRole("heading", { name: /lobby$/u });
    expect(screen.getByText(/^Sam set this up for you\./u)).toBeTruthy();
  });

  it("has only its own settings, with the sign-out warning and blocks without Unblock", async () => {
    window.history.replaceState(null, "", "/settings");
    const { calls } = app({
      "GET /api/v1/me": json(LEO),
      "GET /api/v1/blocks": json({
        blocks: [{ userId: "u7", displayName: "Max", createdAt: Date.UTC(2026, 0, 1) }],
        nextCursor: null,
      }),
      "POST /api/v1/auth/logout": new Response(null, { status: 204 }),
    });
    await screen.findByRole("heading", { name: "Settings" });
    for (const name of ["Appearance", "Blocked players", "Privacy", "Sign out"]) {
      expect(screen.getByRole("heading", { name })).toBeTruthy();
    }
    for (const name of ["Notifications", "Emails", "Feedback", "Account", "Household"]) {
      expect(screen.queryByRole("heading", { name })).toBeNull();
    }
    await screen.findByText(/^Max/u);
    expect(screen.queryByRole("button", { name: /Unblock/u })).toBeNull();
    expect(screen.getByText("Ask Sam to unblock someone.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign out everywhere…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out…" }));
    expect(screen.getByText("You'll need Sam to sign you in again.")).toBeTruthy();
    expect(calls.some((call) => call.path === "/api/v1/auth/logout")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(calls.some((call) => call.path === "/api/v1/auth/logout")).toBe(true);
  });

  it("shows Notifications in Settings when its adult allows them", async () => {
    window.history.replaceState(null, "", "/settings");
    app({ "GET /api/v1/me": json({ ...LEO, settings: { ...LEO.settings, notifications: true } }) });
    await screen.findByRole("heading", { name: "Notifications" });
  });

  it("doesn't reach Household", async () => {
    window.history.replaceState(null, "", "/settings/household");
    app({ "GET /api/v1/me": json(LEO) });
    await screen.findByRole("heading", { name: "Page not found" });
  });
});

describe("the pairing screen keeps nothing", () => {
  it("isn't remembered as where a signed-out visit was headed", async () => {
    window.history.replaceState(null, "", "/pair");
    app({});
    await screen.findByLabelText("Pairing code");
    fireEvent.click(screen.getByRole("link", { name: "Back to sign in" }));
    await screen.findByRole("heading", { name: "Sign in" });
    await waitFor(() => {
      expect(window.location.pathname).toBe("/signin");
    });
    const { peekReturnPath } = await import("../return-path.js");
    expect(peekReturnPath()).toBeNull();
  });
});
