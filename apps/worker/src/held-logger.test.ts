import type { Logger } from "@your-move/server";
import { describe, expect, it } from "vitest";

import { heldLogger } from "./held-logger.js";

describe("heldLogger", () => {
  it("holds lines until it is released, writes them once and in order, then holds nothing", () => {
    const written: unknown[] = [];
    const write =
      (level: string): Logger["info"] =>
      (msg, fields) =>
        written.push([level, msg, fields]);
    const log = heldLogger({
      debug: write("debug"),
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
    });
    log.warn("first", { count: 1 });
    log.error("second");
    expect(written).toEqual([]);
    const held = [
      ["warn", "first", { count: 1 }],
      ["error", "second", undefined],
    ];
    log.release();
    expect(written).toEqual(held);
    log.info("third");
    log.debug("fourth");
    log.release();
    expect(written).toEqual([
      ...held,
      ["info", "third", undefined],
      ["debug", "fourth", undefined],
    ]);
  });
});
