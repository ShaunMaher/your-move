import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { renderHeadersFile } from "@your-move/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deployPaths } from "./config.js";
import { checkStaticHeaders, type DeployOptions, runDeploy, runMigrations } from "./deploy.js";
import { DATABASE_ID, INSTALLED, testSettings } from "./test-support.js";
import type { Wrangler, WranglerRun } from "./wrangler.js";

const SECRETS = {
  APP_SECRET: Buffer.alloc(32, 7).toString("base64"),
  EMAIL_API_KEY: "hunter2hunter2",
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "deploy-test-"));
  vi.stubEnv("TMPDIR", join(root, "tmp"));
  const paths = deployPaths(root);
  const write = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  mkdirSync(join(root, "tmp"));
  write(paths.main, "");
  write(paths.installed, "{}");
  write(join(paths.assets, "_headers"), renderHeadersFile({ hsts: true, turnstile: false }));
  write(
    paths.example,
    readFileSync(new URL("../../../apps/worker/wrangler.example.toml", import.meta.url), "utf8"),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const good = (stdout = ""): WranglerRun => ({ ok: true, stdout, output: stdout });
const bad = (output: string): WranglerRun => ({ ok: false, stdout: "", output });
const rows = (games: readonly object[]) =>
  good(JSON.stringify([{ results: games, success: true, meta: {} }]));
const NO_WORKER = bad("This Worker does not exist on your account. [code: 10007]");

type Step = "exists" | "games" | "migrate" | "deploy";
const ALL_GOOD: Record<Step, WranglerRun> = {
  exists: good("[]"),
  games: rows([]),
  migrate: good("No migrations to apply!"),
  deploy: good("Deployed"),
};

/** Runs a deploy over a wrangler that answers each step as given. */
async function deploy(
  answers: Partial<Record<Step, WranglerRun>>,
  options: Partial<DeployOptions> = {},
) {
  const calls: { step: Step; args: readonly string[]; input: string | undefined }[] = [];
  const lines: string[] = [];
  const wrangler: Wrangler = (args, input) => {
    const step = ({ deployments: "exists", d1: args[1] === "execute" ? "games" : "migrate" }[
      args[0] ?? ""
    ] ?? "deploy") as Step;
    calls.push({ step, args, input });
    const config = args[args.indexOf("--config") + 1] ?? "";
    expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({ name: "example-beta" });
    return { ...ALL_GOOD, ...answers }[step];
  };
  let error = "";
  try {
    await runDeploy(
      {
        settings: testSettings(),
        paths: deployPaths(root),
        installed: INSTALLED,
        wrangler,
        log: (line) => lines.push(line),
      },
      {
        secrets: {},
        allowOrphans: false,
        takeOverHostname: false,
        dryRun: false,
        resolves: () => Promise.resolve(false),
        ...options,
      },
    );
  } catch (thrown) {
    error = (thrown as Error).message;
  }
  // The configuration names the account: it never outlives the command.
  expect(readdirSync(join(root, "tmp"))).toEqual([]);
  return { calls, steps: calls.map((call) => call.step), output: lines.join("\n"), error };
}

describe("runDeploy (09 §6)", () => {
  it("checks for orphans, migrates, then deploys the prebuilt Worker, all on the real database", async () => {
    const { calls, steps, error } = await deploy({});
    expect(error).toBe("");
    expect(steps).toEqual(["exists", "games", "migrate", "deploy"]);
    expect(calls[1]?.args).toContain("--remote");
    expect(calls[2]?.args).toContain("--remote");
    expect(calls[3]?.args.slice(0, 2)).toEqual(["deploy", "--no-bundle"]);
    expect(calls[3]?.args).not.toContain("--secrets-file");
  });

  it("stops before changing anything when live games would be orphaned", async () => {
    const games = rows([{ id: "g1", game_type: "gone", game_version: 1 }]);
    const refused = await deploy({ games });
    expect(refused.steps).toEqual(["exists", "games"]);
    expect(refused.error).toContain("game g1 (gone v1): type not installed");
    const allowed = await deploy({ games }, { allowOrphans: true });
    expect(allowed.steps).toEqual(["exists", "games", "migrate", "deploy"]);
    expect(allowed.output).toContain("1 orphaned (allowed");
  });

  it("stops when the database can't be read, without naming it", async () => {
    const { steps, error } = await deploy({
      games: bad(`database ${DATABASE_ID}: no such table: users`),
    });
    expect(steps).toEqual(["exists", "games"]);
    expect(error).toContain("<database id>");
  });

  it("doesn't deploy when a migration fails", async () => {
    const { steps, error } = await deploy({ migrate: bad("duplicate column name") });
    expect(steps).toEqual(["exists", "games", "migrate"]);
    expect(error).toContain("duplicate column name");
  });

  it("does a first deploy on an empty database, sending the secrets as input only", async () => {
    const { calls, steps, output, error } = await deploy(
      { exists: NO_WORKER, games: bad("no such table: games: SQLITE_ERROR [code: 7500]") },
      { secrets: SECRETS },
    );
    expect(error).toBe("");
    expect(steps).toEqual(["exists", "games", "migrate", "deploy"]);
    expect(JSON.parse(calls[3]?.input ?? "")).toEqual(SECRETS);
    const seen = JSON.stringify(calls.map((call) => call.args)) + output;
    for (const secret of Object.values(SECRETS)) expect(seen).not.toContain(secret);
    expect(output).toContain("APP_SECRET, EMAIL_API_KEY");
  });

  it("refuses a first deploy without every secret it needs", async () => {
    const { steps, error } = await deploy(
      { exists: NO_WORKER },
      { secrets: { APP_SECRET: SECRETS.APP_SECRET } },
    );
    expect(steps).toEqual(["exists"]);
    expect(error).toMatch(/--secrets-dir; missing: EMAIL_API_KEY/u);
  });

  it("takes over a hostname in use only when told to", async () => {
    const first = { secrets: SECRETS, resolves: () => Promise.resolve(true) };
    const refused = await deploy({ exists: NO_WORKER }, first);
    expect(refused.steps).toEqual(["exists"]);
    expect(refused.error).toContain("--take-over-hostname");
    const allowed = await deploy({ exists: NO_WORKER }, { ...first, takeOverHostname: true });
    expect(allowed.error).toBe("");
  });

  it("doesn't take another failure for a Worker that doesn't exist", async () => {
    const { steps, error } = await deploy({ exists: bad("Authentication error [code: 10000]") });
    expect(steps).toEqual(["exists"]);
    expect(error).toContain("Authentication error");
  });

  it("checks the secrets' form before anything else, without quoting them", async () => {
    const { steps, error } = await deploy({}, { secrets: { APP_SECRET: "hunter2" } });
    expect(steps).toEqual([]);
    expect(error).toContain("APP_SECRET");
    expect(error).not.toContain("hunter2");
  });

  it("rehearses on a local database and stops short of uploading", async () => {
    const { calls, steps } = await deploy({}, { dryRun: true });
    expect(steps).toEqual(["games", "migrate", "deploy"]);
    expect(calls.flatMap((call) => call.args)).not.toContain("--remote");
    expect(calls[0]?.args).toContain("--local");
    expect(calls[2]?.args).toContain("--dry-run");
  });
});

describe("runMigrations", () => {
  it("only applies the migrations", async () => {
    const wrangler = vi.fn<Wrangler>(() => good());
    const context = { settings: testSettings(), paths: deployPaths(root), installed: INSTALLED };
    await runMigrations({ ...context, wrangler, log: () => undefined });
    expect(wrangler).toHaveBeenCalledOnce();
    expect(wrangler.mock.calls[0]?.[0].slice(0, 3)).toEqual(["d1", "migrations", "apply"]);
  });
});

describe("checkStaticHeaders", () => {
  it("refuses a build for local development, and no build", () => {
    const paths = deployPaths(root);
    checkStaticHeaders(paths);
    writeFileSync(
      join(paths.assets, "_headers"),
      renderHeadersFile({ hsts: false, turnstile: false }),
    );
    expect(() => {
      checkStaticHeaders(paths);
    }).toThrow(/static headers aren't a deployment's/u);
    rmSync(paths.main);
    expect(existsSync(paths.main)).toBe(false);
    expect(() => {
      checkStaticHeaders(paths);
    }).toThrow(/run pnpm build first/u);
  });
});
