import { describe, expect, it } from "vitest";

import { settledOnce } from "./settled.js";

describe("settledOnce", () => {
  it("makes the value once and keeps it", async () => {
    let made = 0;
    const get = settledOnce(() => Promise.resolve({ made: ++made }));
    const first = await get();
    expect(await get()).toBe(first);
    expect(made).toBe(1);
  });

  it("doesn't wait for a first use that never finishes (W2-S-1)", async () => {
    let calls = 0;
    const get = settledOnce(() =>
      ++calls === 1 ? new Promise<object>(() => undefined) : Promise.resolve({ calls }),
    );
    void get();
    expect(await get()).toEqual({ calls: 2 });
    expect(await get()).toEqual({ calls: 2 });
  });

  it("keeps no failure", async () => {
    let calls = 0;
    const get = settledOnce(() =>
      ++calls === 1 ? Promise.reject(new Error("no")) : Promise.resolve({ calls }),
    );
    await expect(get()).rejects.toThrow("no");
    expect(await get()).toEqual({ calls: 2 });
  });
});
