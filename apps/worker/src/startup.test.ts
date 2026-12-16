/** When the Worker's app is built, kept and rebuilt (docs/spec/09-operations.md §3). */
import { ConfigError, createJsonLogger } from "@your-move/server";
import { describe, expect, it, vi } from "vitest";

import { type Env, StartupError, type WorkerBuild } from "./build.js";
import { heldLogger } from "./held-logger.js";
import { type StartupFailure, startWorker } from "./startup.js";

const DB = { name: "database" };
const ENV: Env = { APP_NAME: "Games", APP_SECRET: "secret-one", DB };

function setup(first: Env = ENV) {
  const lines: string[] = [];
  const failures: StartupFailure[] = [];
  const build = vi.fn((env: Env): WorkerBuild => {
    if (env["APP_SECRET"] === undefined) throw new ConfigError(["APP_SECRET: is required"]);
    if (env["APP_SECRET"] === "odd") throw new TypeError("cannot use secret odd");
    if (env["DB"] === undefined) throw new StartupError("The D1 binding DB is missing.");
    const sink = (line: string): void => void lines.push((JSON.parse(line) as { msg: string }).msg);
    const log = heldLogger(createJsonLogger({ level: "info", now: () => new Date(0), sink }));
    log.warn("logged by the build");
    return { builtFrom: env, log } as unknown as WorkerBuild;
  });
  const workerFor = startWorker(build, first, (failure) => failures.push(failure));
  return { build, failures, lines, workerFor };
}

describe("startWorker", () => {
  it("builds once at startup, and never for requests with the same configuration", () => {
    const { build, workerFor } = setup();
    expect(build).toHaveBeenCalledTimes(1);
    const worker = workerFor({ ...ENV });
    expect(worker).not.toBeNull();
    // Workers hands each request its own `env` object; the order of its names doesn't matter.
    expect(workerFor({ DB, APP_SECRET: "secret-one", APP_NAME: "Games" })).toBe(worker);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("writes what the build logged with the first request, once", () => {
    const { lines, workerFor } = setup();
    expect(lines).toEqual([]);
    workerFor(ENV);
    workerFor(ENV);
    expect(lines).toEqual(["logged by the build"]);
  });

  it.each<[string, Env]>([
    ["a rotated secret", { ...ENV, APP_SECRET: "secret-two" }],
    ["a new variable", { ...ENV, LOG_LEVEL: "debug" }],
    ["a variable removed", { APP_SECRET: "secret-one", DB }],
    ["a variable renamed", { APP_TITLE: "Games", APP_SECRET: "secret-one", DB }],
    ["another database", { ...ENV, DB: { name: "database" } }],
  ])("rebuilds for %s, once", (_change, changed) => {
    const { build, lines, workerFor } = setup();
    const before = workerFor(ENV);
    const after = workerFor(changed);
    expect(after).not.toBe(before);
    expect(build).toHaveBeenLastCalledWith(changed);
    expect(workerFor({ ...changed })).toBe(after);
    expect(build).toHaveBeenCalledTimes(2);
    expect(lines).toEqual([
      "logged by the build",
      "logged by the build",
      "the app was rebuilt: its configuration changed",
    ]);
  });

  it("sees a change made to the object it was built from", () => {
    const env = { ...ENV };
    const { build, workerFor } = setup(env);
    env["APP_SECRET"] = "secret-two";
    workerFor(env);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed build, reported for each request, until the configuration changes", () => {
    const { build, failures, workerFor } = setup({ DB });
    expect(failures).toEqual([]);
    expect(workerFor({ DB })).toBeNull();
    expect(workerFor({ DB })).toBeNull();
    expect(build).toHaveBeenCalledTimes(1);
    expect(failures).toHaveLength(2);
    expect(failures[0]?.errorClass).toBe("ConfigError");
    expect(failures[0]?.message).toContain("APP_SECRET: is required");
    expect(workerFor(ENV)).not.toBeNull();
    expect(build).toHaveBeenCalledTimes(2);
    expect(failures).toHaveLength(2);
  });

  it("never runs on with the old app when the new configuration is bad", () => {
    const { failures, workerFor } = setup();
    expect(workerFor(ENV)).not.toBeNull();
    expect(workerFor({ ...ENV, DB: undefined })).toBeNull();
    expect(failures).toEqual([
      { message: "The D1 binding DB is missing.", errorClass: "StartupError" },
    ]);
  });

  it("describes an unexpected error by its class only, and keeps that failure too", () => {
    const odd = { ...ENV, APP_SECRET: "odd" };
    const { build, failures, workerFor } = setup(odd);
    expect(workerFor(odd)).toBeNull();
    expect(workerFor(odd)).toBeNull();
    expect(build).toHaveBeenCalledTimes(1);
    // The message may quote configuration.
    const failure = { message: "startup failed", errorClass: "TypeError" };
    expect(failures).toEqual([failure, failure]);
  });

  describe("where each request gets new binding objects", () => {
    const fresh = (more: Env = {}): Env => ({ ...ENV, DB: { name: "database" }, ...more });

    it("rebuilds once, then compares only names and text", () => {
      const { build, workerFor } = setup();
      const worker = workerFor(fresh());
      for (let i = 0; i < 5; i++) expect(workerFor(fresh())).toBe(worker);
      expect(build).toHaveBeenCalledTimes(2);
      const rotated = fresh({ APP_SECRET: "secret-two" });
      expect(workerFor(rotated)).not.toBe(worker);
      expect(build).toHaveBeenLastCalledWith(rotated);
      workerFor(fresh({ APP_SECRET: "secret-two" }));
      expect(build).toHaveBeenCalledTimes(3);
    });

    it("doesn't take two real changes of a binding, with requests between them, for that", () => {
      const { build, workerFor } = setup();
      for (const env of [fresh(), fresh()]) {
        const worker = workerFor(env);
        expect(workerFor({ ...env })).toBe(worker);
      }
      expect(build).toHaveBeenCalledTimes(3);
    });
  });
});
