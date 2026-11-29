import { afterEach, describe, expect, it, vi } from "vitest";

import { buildVersion } from "./build-version.js";

/** A controlling worker that answers VERSION with `answer` (or nothing, or throws). */
function controller(answer: { reply?: unknown; throws?: boolean } = {}) {
  const postMessage = vi.fn((message: unknown, ports: MessagePort[]) => {
    if (answer.throws === true) throw new DOMException("gone", "InvalidStateError");
    if (message === "VERSION" && "reply" in answer) ports[0]?.postMessage(answer.reply);
  });
  return { container: { controller: { postMessage } as unknown as ServiceWorker }, postMessage };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("buildVersion (07 §4, alpha A28)", () => {
  it("asks the controlling worker on a port of its own and answers its version", async () => {
    const { container, postMessage } = controller({ reply: "0a1b2c3d4e5f" });
    expect(await buildVersion(container)).toBe("0a1b2c3d4e5f");
    expect(postMessage).toHaveBeenCalledOnce();
    expect(postMessage.mock.calls[0]?.[0]).toBe("VERSION");
    expect(postMessage.mock.calls[0]?.[1]).toHaveLength(1);
  });

  it("has none without service workers or a worker in control", async () => {
    expect(await buildVersion(null)).toBeUndefined();
    expect(await buildVersion({ controller: null })).toBeUndefined();
  });

  it.each([
    ["not a string", 42],
    ["empty", ""],
    ["too long", "a".repeat(33)],
    ["markup", "<b>1</b>"],
  ])("ignores an answer that is %s", async (_name, reply) => {
    expect(await buildVersion(controller({ reply }).container)).toBeUndefined();
  });

  it("has none when the worker can't be asked", async () => {
    expect(await buildVersion(controller({ throws: true }).container)).toBeUndefined();
  });

  it("gives up after the wait when the worker doesn't answer", async () => {
    vi.useFakeTimers();
    const asked = buildVersion(controller().container, 1000);
    await vi.advanceTimersByTimeAsync(999);
    let settled = false;
    void asked.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await asked).toBeUndefined();
  });
});
