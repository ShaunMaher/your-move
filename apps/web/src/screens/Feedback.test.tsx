/** Send feedback (07 §1, 05 §Feedback; alpha A28): the form, what it sends, and its entry points. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../App.js";
import { feedbackState, readFeedbackEntry } from "../feedback-entry.js";
import { CONFIG, fakeApi, json, ME, problem } from "../test-support.js";

type Answer = Parameters<typeof fakeApi>[0][string];

function routes(answer: Answer = json({ id: "f1" }, 201)) {
  return fakeApi({
    "GET /api/v1/config": json(CONFIG),
    "GET /api/v1/me": json(ME),
    "GET /api/v1/games": json({ games: [], nextCursor: null }),
    "GET /api/v1/catalog": json({ games: [] }),
    "POST /api/v1/feedback": answer,
  });
}

/** Opens `/feedback` as the app would: with `state` from the screen it was opened from, or none. */
async function openFeedback(state: unknown = null, answer?: Answer) {
  window.history.replaceState(state, "", "/feedback");
  const fake = routes(answer);
  render(<App api={fake.api} />);
  await screen.findByRole("heading", { level: 1, name: "Send feedback" });
  return fake;
}

const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your message" });
const type = (text: string) => {
  fireEvent.change(message(), { target: { value: text } });
};
const send = () => {
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
};
const posts = (calls: readonly { method: string; path: string; body: unknown }[]) =>
  calls.filter((call) => call.method === "POST" && call.path === "/api/v1/feedback");

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("the feedback form", () => {
  it("asks what it is about, with nothing chosen, a labelled message with its count, and says what else is sent", async () => {
    await openFeedback(feedbackState("/"));
    const group = screen.getByRole("group", { name: "What is it about?" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.getAttribute("value")),
    ).toEqual(["bug", "idea"]);
    expect(radio("Something's not working").checked).toBe(false);
    expect(radio("An idea").checked).toBe(false);
    expect(message().maxLength).toBe(2000);
    expect(message().getAttribute("aria-describedby")).toBe("feedback-count feedback-problem");
    expect(document.getElementById("feedback-count")?.textContent).toBe("0 of 2,000 characters");
    type("Hello");
    expect(document.getElementById("feedback-count")?.textContent).toBe("5 of 2,000 characters");
    expect(
      screen.getByText(
        "We'll also send the app version, the screen you came from and your browser and device type.",
      ),
    ).toBeDefined();
    expect(document.body.textContent).toContain("Tell the people who run Family Games");
  });

  it("sends an idea with the screen it came from, then says thanks, focused, and can start again", async () => {
    const { calls } = await openFeedback(feedbackState("/"));
    fireEvent.click(radio("An idea"));
    type("A rematch button on the list?");
    send();
    const thanks = await screen.findByText("Thanks — sent.");
    expect(thanks.getAttribute("role")).toBe("status");
    await waitFor(() => {
      expect(document.activeElement).toBe(thanks);
    });
    expect(posts(calls).map((call) => call.body)).toEqual([
      { kind: "idea", text: "A rematch button on the list?", screen: "/" },
    ]);
    // One way back, the bar's (A28-P-4).
    expect(screen.getAllByRole("link", { name: /^Back/u })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Send more feedback" }));
    expect(message().value).toBe("");
    expect(radio("An idea").checked).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Send feedback" }),
    );
  });

  it("from a game, has the problem kind chosen and sends the game screen's pattern", async () => {
    const { calls } = await openFeedback(feedbackState("/g/:id", true));
    expect(radio("Something's not working").checked).toBe(true);
    type("The tiles vanished.");
    send();
    await screen.findByText("Thanks — sent.");
    expect(posts(calls)[0]?.body).toEqual({
      kind: "bug",
      text: "The tiles vanished.",
      screen: "/g/:id",
    });
  });

  it.each([
    ["no state (the address typed, a new tab)", null],
    ["another screen's state", { other: true }],
    ["a path, not a pattern", { feedback: { from: "/g/3f2b8c1e" } }],
    ["a query", { feedback: { from: "/new?type=words" } }],
    ["a fragment", { feedback: { from: "/join#token" } }],
  ])("sends no screen with %s", async (_name, state) => {
    const { calls } = await openFeedback(state);
    fireEvent.click(radio("Something's not working"));
    type("Broken.");
    send();
    await screen.findByText("Thanks — sent.");
    expect(posts(calls)[0]?.body).toEqual({ kind: "bug", text: "Broken." });
  });

  it("sends the service worker's build version as appVersion", async () => {
    const postMessage = vi.fn((message: unknown, ports: MessagePort[]) => {
      if (message === "VERSION") ports[0]?.postMessage("0a1b2c3d4e5f");
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: { postMessage } },
    });
    const { calls } = await openFeedback(feedbackState("/settings"));
    fireEvent.click(radio("An idea"));
    type("Bigger tiles.");
    send();
    await screen.findByText("Thanks — sent.");
    expect(posts(calls)[0]?.body).toEqual({
      kind: "idea",
      text: "Bigger tiles.",
      screen: "/settings",
      appVersion: "0a1b2c3d4e5f",
    });
  });

  it.each([
    ["no choice", null, "Hello", "Choose what it's about."],
    ["only spaces", "An idea", " \n\t ", "Write something first."],
  ])("with %s says so and sends nothing", async (_name, choice, text, said) => {
    const { calls } = await openFeedback(feedbackState("/"));
    if (choice !== null) fireEvent.click(radio(choice));
    type(text);
    send();
    expect((await screen.findByRole("alert")).textContent).toBe(said);
    expect(posts(calls)).toEqual([]);
    // Choosing clears the problem line.
    fireEvent.click(radio("Something's not working"));
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it.each([
    [
      "the network is down",
      new TypeError("offline"),
      "You seem to be offline. Check your connection and try again.",
    ],
    [
      "it is rate limited",
      problem(429, "RATE_LIMITED"),
      "You've sent a lot of feedback recently. Please try again later.",
    ],
    [
      "the server refuses the text",
      problem(400, "BAD_REQUEST"),
      "Your message couldn't be sent as it is. Remove any unusual characters and try again.",
    ],
    ["the server fails", problem(500, "INTERNAL"), "Something went wrong. Please try again."],
    [
      "onboarding is needed again",
      problem(403, "ONBOARDING_REQUIRED"),
      "Something went wrong. Please try again.",
    ],
  ])("when %s, says so and keeps what was written", async (_name, answer, said) => {
    await openFeedback(feedbackState("/"), answer);
    fireEvent.click(radio("An idea"));
    type("Keep me.");
    send();
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(said);
    });
    expect(message().value).toBe("Keep me.");
    expect(radio("An idea").checked).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
  });

  it("goes to sign-in when the session is gone", async () => {
    await openFeedback(feedbackState("/"), problem(401, "UNAUTHENTICATED"));
    fireEvent.click(radio("An idea"));
    type("Hi.");
    send();
    await screen.findByRole("heading", { name: "Sign in" });
  });

  it("is disabled and says Sending… while it sends, and sends once", async () => {
    let answer: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { calls } = await openFeedback(feedbackState("/"), () => pending);
    fireEvent.click(radio("An idea"));
    type("Wait for it.");
    send();
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Sending…" });
    expect(button.disabled).toBe(true);
    fireEvent.submit(button.closest("form")!);
    await act(async () => {
      answer(json({ id: "f1" }, 201));
      await pending;
    });
    await screen.findByText("Thanks — sent.");
    expect(posts(calls)).toHaveLength(1);
  });

  it("Back returns through the history when the app opened it, else goes to the game list", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    await openFeedback(feedbackState("/settings"));
    fireEvent.click(screen.getByRole("link", { name: "Back" }));
    expect(back).toHaveBeenCalledOnce();
    cleanup();
    await openFeedback(null);
    expect(screen.getByRole("link", { name: "Back to games" }).getAttribute("href")).toBe("/");
    back.mockRestore();
  });
});

describe("the entry points", () => {
  it("the game list's Send feedback link opens it from /", async () => {
    window.history.replaceState(null, "", "/");
    const fake = routes();
    render(<App api={fake.api} />);
    const link = await screen.findByRole("link", { name: "Send feedback" });
    expect(link.getAttribute("href")).toBe("/feedback");
    fireEvent.click(link);
    await screen.findByRole("heading", { level: 1, name: "Send feedback" });
    expect(window.history.state).toEqual({ feedback: { from: "/" } });
    expect(radio("Something's not working").checked).toBe(false);
  });

  it("Settings' Feedback section opens it from /settings", async () => {
    window.history.replaceState(null, "", "/settings");
    const fake = routes();
    render(<App api={fake.api} />);
    const section = await screen.findByRole("region", { name: "Feedback" });
    fireEvent.click(within(section).getByRole("link", { name: "Send feedback" }));
    await screen.findByRole("heading", { level: 1, name: "Send feedback" });
    expect(window.history.state).toEqual({ feedback: { from: "/settings" } });
  });
});

describe("readFeedbackEntry", () => {
  it.each([
    [{ feedback: { from: "/" } }, { from: "/" }],
    [{ feedback: { from: "/g/:id", bug: true } }, { from: "/g/:id", bug: true }],
    [{ feedback: { from: "/g/:id", bug: "yes" } }, { from: "/g/:id" }],
    [{ feedback: { from: `/${"a".repeat(24)}/${"b".repeat(24)}/cccccccccccccc` } }, null],
    [{ feedback: { from: 7 } }, null],
    [{ feedback: null }, null],
    [{ feedback: {} }, null],
    ["/g/:id", null],
    [undefined, null],
  ])("reads %j as %j", (state, entry) => {
    expect(readFeedbackEntry(state)).toEqual(entry);
  });
});
