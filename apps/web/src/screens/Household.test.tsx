/**
 * Settings › Household (07 §1, 06 §9.2, §9.3; alpha A33): the way in from Settings, the adult-age
 * confirmation, Add a child (name, consent, then the emailed code), the consent renewal, rename,
 * notifications and delete, and the reduced Household with child profiles turned off.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { App } from "../App.js";
import { forgetCatalog } from "../catalog.js";
import { CATALOG, CONFIG, fakeApi, json, ME, problem } from "../test-support.js";

const ON = { ...CONFIG, childProfiles: { adultAge: 18 } };
const ADULT = { ...ME, adultAttested: true };

beforeEach(() => {
  window.history.replaceState(null, "", "/settings/household");
});
afterEach(() => {
  cleanup();
  forgetCatalog();
});

function child(over: Record<string, unknown> = {}) {
  return {
    id: "c1",
    displayName: "Leo",
    settings: { notifications: false, theme: "system" },
    consentRequired: false,
    createdAt: 0,
    deviceCount: 0,
    ...over,
  };
}

type Routes = Parameters<typeof fakeApi>[0];

function app(routes: Routes, config: object = ON, me: object = ADULT) {
  const fake = fakeApi({
    "GET /api/v1/config": json(config),
    "GET /api/v1/me": json(me),
    "GET /api/v1/household/children": json({ children: [] }),
    ...routes,
  });
  render(<App api={fake.api} />);
  return fake;
}

const heading = () => screen.findByRole("heading", { name: "Household", level: 1 });

describe("Settings › Household", () => {
  it("is linked from Settings for an adult while child profiles are offered, and only then", async () => {
    window.history.replaceState(null, "", "/settings");
    app({});
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.getByRole("link", { name: "Your children's profiles" })).toBeTruthy();
    cleanup();
    app({}, CONFIG);
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.queryByRole("link", { name: "Your children's profiles" })).toBeNull();
  });

  it("asks an adult to confirm their age before adding a child", async () => {
    const { calls } = app({ "PATCH /api/v1/me": json(ADULT) }, ON, { ...ME, adultAttested: false });
    await heading();
    expect(screen.queryByRole("button", { name: "Add a child" })).toBeNull();
    // The age only (07 §1): parental responsibility is the consent screen's.
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "I'm 18 or older" });
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByRole("button", { name: "Add a child" });
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { adultAttested: true } });
  });

  it("adds a child: name with its warning, the consent unticked, then the emailed code", async () => {
    let added = false;
    const { calls } = app({
      "GET /api/v1/household/children": () => json({ children: added ? [child()] : [] }),
      "POST /api/v1/household/children": (call) => {
        const body = call.body as { stepUpCode?: string };
        if (body.stepUpCode === undefined) return problem(403, "STEP_UP_REQUIRED");
        if (body.stepUpCode !== "12345678") return problem(400, "INVALID_CODE");
        added = true;
        return json({ id: "c1", displayName: "Leo" }, 201);
      },
      "POST /api/v1/me/step-up/otp": json({}, 202),
    });
    await heading();
    await screen.findByText("You haven't added a child profile yet.");
    fireEvent.click(screen.getByRole("button", { name: "Add a child" }));
    const sheet = await screen.findByRole("dialog", { name: "Add a child" });
    expect(within(sheet).getByText(/Don't use your child's full name\./u)).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText("Your child's name"), {
      target: { value: "Leo" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Continue" }));
    const consent = await within(sheet).findByRole<HTMLInputElement>("checkbox", {
      name: /parental responsibility/u,
    });
    expect(consent.checked).toBe(false);
    const add = within(sheet).getByRole<HTMLButtonElement>("button", { name: "Add Leo" });
    expect(add.disabled).toBe(true);
    expect(within(sheet).getByText(/ops@example\.org/u)).toBeTruthy();
    fireEvent.click(consent);
    fireEvent.click(add);
    const code = await within(sheet).findByLabelText("Code from your email");
    expect(
      within(sheet).getByText(
        /This code also lets this device make other changes to your household for 10 minutes\. Never read it out or send it to anyone\./u,
      ),
    ).toBeTruthy();
    expect(calls.filter((call) => call.path === "/api/v1/me/step-up/otp")).toEqual([
      expect.objectContaining({ body: { purpose: "child_create" } }),
    ]);
    fireEvent.change(code, { target: { value: "0000 0000" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add Leo" }));
    await within(sheet).findByText(/That code is wrong or has expired/u);
    fireEvent.change(code, { target: { value: "1234 5678" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add Leo" }));
    await screen.findByText("Added Leo.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("heading", { name: "Leo", level: 3 })).toBeTruthy();
    expect(
      calls.filter((call) => call.method === "POST" && call.path.endsWith("/children")).at(-1)
        ?.body,
    ).toEqual({
      displayName: "Leo",
      consent: true,
      stepUpCode: "12345678",
    });
  });

  it("goes back to the name when the server refuses it", async () => {
    app({ "POST /api/v1/household/children": problem(400, "BAD_REQUEST") });
    await heading();
    fireEvent.click(await screen.findByRole("button", { name: "Add a child" }));
    const sheet = await screen.findByRole("dialog", { name: "Add a child" });
    fireEvent.change(within(sheet).getByLabelText("Your child's name"), {
      target: { value: "admin" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Continue" }));
    fireEvent.click(
      await within(sheet).findByRole("checkbox", { name: /parental responsibility/u }),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Add admin" }));
    await within(sheet).findByText(/That name can't be used/u);
    expect(within(sheet).getByLabelText("Your child's name")).toBeTruthy();
  });

  it("shows the consent screen first for a child whose consent needs renewing", async () => {
    let renewed = false;
    const { calls } = app({
      "GET /api/v1/household/children": () =>
        json({ children: [child({ consentRequired: !renewed })] }),
      "PATCH /api/v1/household/children/c1": () => {
        renewed = true;
        return json(child());
      },
    });
    const renew = await screen.findByRole("heading", { name: "Your consent for Leo" });
    // The consent screen comes first: no new child until it is given (07 §1).
    expect(screen.queryByRole("button", { name: "Add a child" })).toBeNull();
    const section = renew.closest("section");
    if (section === null) throw new Error("no section");
    fireEvent.click(within(section).getByRole("checkbox", { name: /parental responsibility/u }));
    fireEvent.click(within(section).getByRole("button", { name: "Give consent" }));
    await screen.findByText("Consent saved for Leo.");
    expect(screen.queryByRole("heading", { name: "Your consent for Leo" })).toBeNull();
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { consent: true } });
    // The screen went with the focus in it: the page's heading has it now.
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Household", level: 1 }),
    );
    expect(screen.getByRole("button", { name: "Add a child" })).toBeTruthy();
  });

  it("asks for the code in the consent screen, with ids of its own, and says a 400 is no name problem", async () => {
    app({
      "GET /api/v1/household/children": json({ children: [child({ consentRequired: true })] }),
      "PATCH /api/v1/household/children/c1": (call) =>
        (call.body as { stepUpCode?: string }).stepUpCode === undefined
          ? problem(403, "STEP_UP_REQUIRED")
          : problem(400, "BAD_REQUEST"),
      "POST /api/v1/me/step-up/otp": json({}, 202),
    });
    const renew = await screen.findByRole("heading", { name: "Your consent for Leo" });
    const section = renew.closest("section");
    if (section === null) throw new Error("no section");
    fireEvent.click(within(section).getByRole("checkbox", { name: /parental responsibility/u }));
    fireEvent.click(within(section).getByRole("button", { name: "Give consent" }));
    const code = await within(section).findByLabelText("Code from your email");
    fireEvent.change(code, { target: { value: "1234 5678" } });
    fireEvent.click(within(section).getByRole("button", { name: "Give consent" }));
    await within(section).findByText("Something went wrong. Please try again.");
    expect(within(section).queryByText(/That name can't be used/u)).toBeNull();
    // Every id on the page is its own, and the field's description names this form's problem.
    const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    const described = code.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(described.every((id) => section.querySelector(`[id="${id}"]`) !== null)).toBe(true);
  });

  it("renames a child and turns its notifications on", async () => {
    const { calls } = app({
      "GET /api/v1/household/children": json({ children: [child()] }),
      "PATCH /api/v1/household/children/c1": (call) => {
        const body = call.body as { displayName?: string; settings?: { notifications: boolean } };
        return json(
          child({
            displayName: body.displayName ?? "Leo",
            settings: { notifications: body.settings?.notifications ?? false, theme: "system" },
          }),
        );
      },
    });
    const box = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "Notifications on Leo's devices",
    });
    fireEvent.click(box);
    await waitFor(() => {
      expect(box.checked).toBe(true);
    });
    expect(calls.at(-1)?.body).toEqual({ settings: { notifications: true } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const sheet = await screen.findByRole("dialog", { name: "Rename Leo" });
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "Ollie" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await screen.findByText("Renamed to Ollie.");
    expect(calls.at(-1)?.body).toEqual({ displayName: "Ollie" });
  });

  it("says when the child-name budget is spent", async () => {
    app({
      "GET /api/v1/household/children": json({ children: [child()] }),
      "PATCH /api/v1/household/children/c1": problem(429, "RATE_LIMITED"),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    const sheet = await screen.findByRole("dialog", { name: "Rename Leo" });
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "Ollie" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await within(sheet).findByText("That's a lot of changes for now. Please try again later.");
  });

  it("deletes a child after confirming what goes", async () => {
    let gone = false;
    const { calls } = app({
      "GET /api/v1/household/children": () => json({ children: gone ? [] : [child()] }),
      "DELETE /api/v1/household/children/c1": () => {
        gone = true;
        return new Response(null, { status: 204 });
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Delete Leo's profile" }));
    const sheet = await screen.findByRole("dialog", { name: "Delete Leo's profile?" });
    expect(within(sheet).getByText(/keep a "Deleted player"/u)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Delete Leo's profile" }));
    await screen.findByText("Deleted Leo's profile.");
    await screen.findByText("You haven't added a child profile yet.");
    expect(calls.at(-1)).toMatchObject({ method: "GET" });
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("is reduced to the list and delete while child profiles are off", async () => {
    app({ "GET /api/v1/household/children": json({ children: [child()] }) }, CONFIG, {
      ...ME,
      managesChildren: true,
    });
    await heading();
    expect(screen.getByText("Child profiles are turned off on this site.")).toBeTruthy();
    await screen.findByRole("heading", { name: "Leo", level: 3 });
    expect(screen.getByRole("button", { name: "Delete Leo's profile" })).toBeTruthy();
    for (const name of ["Rename", "Add a child"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  const GAME = {
    id: "g1",
    gameType: "words",
    status: "active",
    endReason: null,
    players: [
      { userId: "c1", displayName: "Leo", seat: 0, state: "playing" },
      { userId: "u1", displayName: "Sam", seat: 1, state: "playing" },
    ],
    summary: { headline: [{ seat: 0 }, " leads"] },
    createdAt: 0,
    lastActionAt: 0,
  };
  const ENDED = {
    ...GAME,
    id: "g2",
    status: "finished",
    endReason: "out",
    summary: { headline: [{ seat: 1 }, " won"] },
  };

  // A lobby another created: the child's own row an invitation, with no name for the others'.
  const INVITED = {
    ...GAME,
    id: "g3",
    status: "lobby",
    players: [
      { userId: "c1", displayName: "Leo", seat: null, state: "invited" },
      { displayName: null, seat: null, state: "invited" },
    ],
    summary: { headline: ["Waiting for 1 player"] },
  };

  it("lists a child's games with the public summary and takes the child out after confirming (alpha A36)", async () => {
    let out = false;
    const { calls } = app({
      "GET /api/v1/household/children": json({ children: [child()] }),
      "GET /api/v1/catalog": json(CATALOG),
      "GET /api/v1/household/children/c1/games": () =>
        json({ games: out ? [ENDED] : [GAME, ENDED, INVITED], nextCursor: null }),
      "POST /api/v1/household/children/c1/games/g1/leave": () => {
        out = true;
        return new Response(null, { status: 204 });
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Games" }));
    const sheet = await screen.findByRole("dialog", { name: "Leo's games" });
    expect(await within(sheet).findByText("Leo leads")).toBeTruthy();
    expect(within(sheet).getAllByText("Words with Sam")).toHaveLength(2);
    expect(within(sheet).getByText("Words with Invited player")).toBeTruthy();
    // Only a game Leo is still in can be left: the active game and the invitation, not the finished.
    const [first, ...rest] = within(sheet).getAllByRole("button", {
      name: "Take Leo out of this game",
    });
    expect(rest).toHaveLength(1);
    if (first === undefined) throw new Error("no Take out");
    fireEvent.click(first);
    expect(
      within(sheet).getByText(/Take Leo out of this game\? Before Leo's first move, Leo declines/u),
    ).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Take Leo out" }));
    await within(sheet).findByText("Took Leo out of the game.");
    await waitFor(() => {
      expect(within(sheet).queryByText("Leo leads")).toBeNull();
    });
    expect(calls.some((call) => call.path.endsWith("/games/g1/leave"))).toBe(true);
  });

  it("keeps the games and Take out in the reduced Household (06 §9.1)", async () => {
    app(
      {
        "GET /api/v1/household/children": json({ children: [child()] }),
        "GET /api/v1/household/children/c1/games": json({ games: [GAME], nextCursor: null }),
      },
      CONFIG,
      { ...ME, managesChildren: true },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Games" }));
    const sheet = await screen.findByRole("dialog", { name: "Leo's games" });
    expect(
      await within(sheet).findByRole("button", { name: "Take Leo out of this game" }),
    ).toBeTruthy();
    // Without the catalog, the type's id stands in for its name.
    expect(within(sheet).getByText("words with Sam")).toBeTruthy();
  });

  it("isn't there for an adult with no children while child profiles are off", async () => {
    app({}, CONFIG);
    await screen.findByRole("heading", { name: "Page not found" });
  });
});
