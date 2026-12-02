/**
 * Settings › Household (07 §1, 06 §9.2, §9.3; alpha A33): the way in from Settings, the adult-age
 * confirmation, Add a child (name, consent, then the emailed code), the consent renewal, rename,
 * notifications and delete, and the reduced Household with child profiles turned off.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { App } from "../App.js";
import { CONFIG, fakeApi, json, ME, problem } from "../test-support.js";

const ON = { ...CONFIG, childProfiles: { adultAge: 18 } };
const ADULT = { ...ME, adultAttested: true };

beforeEach(() => {
  window.history.replaceState(null, "", "/settings/household");
});
afterEach(cleanup);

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
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: /I'm 18 or older/u });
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
    const section = renew.closest("section");
    if (section === null) throw new Error("no section");
    fireEvent.click(within(section).getByRole("checkbox", { name: /parental responsibility/u }));
    fireEvent.click(within(section).getByRole("button", { name: "Give consent" }));
    await screen.findByText("Consent saved for Leo.");
    expect(screen.queryByRole("heading", { name: "Your consent for Leo" })).toBeNull();
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { consent: true } });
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

  it("isn't there for an adult with no children while child profiles are off", async () => {
    app({}, CONFIG);
    await screen.findByRole("heading", { name: "Page not found" });
  });
});
