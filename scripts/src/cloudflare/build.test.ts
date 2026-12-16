import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { renderHeadersFile } from "@your-move/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BUILD_ID_PATH,
  builtDictionaries,
  computeBuildId,
  deployableBuildId,
  STATIC_HEADERS,
} from "./build.js";
import { DICTIONARY_INDEX } from "./test-support.js";

let root: string;
let build: { main: string; assets: string };
const asset = (path: string, text: string): void => {
  writeFileSync(join(build.assets, path), text);
};
const seal = (): string => {
  const id = computeBuildId(build);
  asset(BUILD_ID_PATH, `${id}\n`);
  return id;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "build-test-"));
  build = { main: join(root, "index.js"), assets: join(root, "assets") };
  mkdirSync(join(build.assets, "dictionaries"), { recursive: true });
  writeFileSync(build.main, "worker 1");
  asset("_headers", renderHeadersFile(STATIC_HEADERS));
  asset("sw.js", "shell");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the build id", () => {
  it("changes when only the Worker does, and when any static file does", () => {
    const first = seal();
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    expect(seal()).toBe(first);
    writeFileSync(build.main, "worker 2");
    const second = seal();
    expect(second).not.toBe(first);
    asset("dictionaries/index.json", "{}");
    expect(seal()).not.toBe(second);
  });

  it("is refused when a file changed after the build, or there is none", () => {
    expect(() => deployableBuildId(build)).toThrow(/aren't all of one build/u);
    const id = seal();
    expect(deployableBuildId(build)).toBe(id);
    writeFileSync(build.main, "worker 2");
    expect(() => deployableBuildId(build)).toThrow(/aren't all of one build/u);
  });
});

describe("deployableBuildId", () => {
  it("refuses a build for local development, and no build", () => {
    asset("_headers", renderHeadersFile({ hsts: false, turnstile: false }));
    seal();
    expect(() => deployableBuildId(build)).toThrow(/static headers aren't a deployment's/u);
    rmSync(build.main);
    expect(() => deployableBuildId(build)).toThrow(/run pnpm build first/u);
  });
});

describe("builtDictionaries", () => {
  it("reads the ids from the build's index", () => {
    asset("dictionaries/index.json", JSON.stringify(DICTIONARY_INDEX));
    expect(builtDictionaries(build)).toEqual(["enable"]);
  });
});
