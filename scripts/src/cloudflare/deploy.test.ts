import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { renderHeadersFile } from "@your-move/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeployedWorker } from "./account.js";
import { BUILD_ID_PATH, computeBuildId } from "./build.js";
import { deployPaths } from "./config.js";
import { type DeployContext, type DeployOptions, runDeploy, runMigrations } from "./deploy.js";
import {
  ACCOUNT_ID,
  DATABASE_ID,
  DICTIONARY_INDEX,
  INSTALLED,
  testSettings,
} from "./test-support.js";
import type { Wrangler, WranglerRun } from "./wrangler.js";

const SECRETS = {
  APP_SECRET: Buffer.alloc(32, 7).toString("base64"),
  GMAIL_CLIENT_ID: "client-hunter2",
  GMAIL_CLIENT_SECRET: "secret-hunter2",
  GMAIL_REFRESH_TOKEN: "refresh-hunter2",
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
  write(join(paths.assets, "dictionaries/index.json"), JSON.stringify(DICTIONARY_INDEX));
  write(join(paths.assets, BUILD_ID_PATH), computeBuildId(paths));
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
const tables = (...names: readonly string[]) => rows(names.map((name) => ({ name })));
const OURS = tables("_cf_METADATA", "d1_migrations", "sqlite_sequence", "users", "games");
const EMPTY = tables("_cf_METADATA");

type Step = "tables" | "games" | "migrate" | "deploy";
const ALL_GOOD: Record<Step, WranglerRun> = {
  tables: OURS,
  games: rows([]),
  migrate: good("│ 0001_init.sql │ done │"),
  deploy: good("Current Version ID: 00000000-0000-4000-8000-000000000001"),
};
const REPEAT = ["tables", "games", "migrate", "deploy"];
const FIRST = ["tables", "migrate", "deploy"];

interface Found {
  readonly holder: string | null;
  readonly worker: DeployedWorker | null;
  readonly databaseName: string;
}
/** An earlier deploy of this very deployment. */
const DEPLOYED: Found = {
  holder: "example-beta",
  worker: { databaseId: DATABASE_ID, secrets: Object.keys(SECRETS) },
  databaseName: "example-beta-db",
};
const NEW: Partial<Found> = { holder: null, worker: null };

/** A context over a wrangler and an account that answer as given. */
function context(
  answers: Partial<Record<Step, WranglerRun>>,
  found: Partial<Found>,
  more: Partial<DeployContext> = {},
) {
  const calls: { step: Step; args: readonly string[]; input: string | undefined }[] = [];
  const lines: string[] = [];
  const there = { ...DEPLOYED, ...found };
  const wrangler: Wrangler = (args, input) => {
    const [command, sub] = args;
    const reads = args.at(-1)?.includes("sqlite_master") ? "tables" : "games";
    const step = command === "deploy" ? "deploy" : sub === "execute" ? reads : "migrate";
    calls.push({ step, args, input });
    const config = args[args.indexOf("--config") + 1] ?? "";
    expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({ name: "example-beta" });
    return { ...ALL_GOOD, ...answers }[step];
  };
  const subject: DeployContext = {
    settings: testSettings(),
    paths: deployPaths(root),
    installed: INSTALLED,
    wrangler,
    account: {
      hostnameHolder: () => Promise.resolve(there.holder),
      worker: () => Promise.resolve(there.worker),
      databaseName: () => Promise.resolve(there.databaseName),
    },
    publicOutput: false,
    log: (line) => lines.push(line),
    ...more,
  };
  return { subject, calls, lines };
}

async function outcome({ calls, lines }: ReturnType<typeof context>, body: Promise<void>) {
  const error = await body.then(
    () => "",
    (thrown: unknown) => (thrown as Error).message,
  );
  // The configuration names the account: it never outlives the command.
  expect(readdirSync(join(root, "tmp"))).toEqual([]);
  return { calls, steps: calls.map((call) => call.step), output: lines.join("\n"), error };
}

async function deploy(
  answers: Partial<Record<Step, WranglerRun>> = {},
  options: Partial<DeployOptions> = {},
  found: Partial<Found> = {},
  more: Partial<DeployContext> = {},
) {
  const given = context(answers, found, more);
  const check = vi.fn<DeployOptions["check"]>(() => Promise.resolve());
  const result = await outcome(
    given,
    runDeploy(given.subject, {
      secrets: {},
      allowOrphans: false,
      takeOverHostname: false,
      replaceWorker: false,
      dryRun: false,
      resolves: () => Promise.resolve(false),
      startLocal: () => Promise.reject(new Error("nothing runs locally in a real deploy")),
      check,
      ...options,
    }),
  );
  return { ...result, check };
}
const RESOLVES = { resolves: () => Promise.resolve(true) };

describe("runDeploy (09 §6)", () => {
  it("checks for orphans, migrates, deploys the prebuilt Worker, then checks what is served", async () => {
    const { calls, steps, error, check } = await deploy({}, RESOLVES);
    expect(error).toBe("");
    expect(steps).toEqual(REPEAT);
    for (const call of calls.slice(0, 3)) expect(call.args).toContain("--remote");
    expect(calls[3]?.args.slice(0, 2)).toEqual(["deploy", "--no-bundle"]);
    expect(calls[3]?.args).not.toContain("--secrets-file");
    const id = computeBuildId(deployPaths(root));
    expect(check).toHaveBeenCalledExactlyOnceWith("https://beta.example.org", id);
  });

  it("stops before changing anything when live games would be orphaned", async () => {
    const games = rows([{ id: "g1", game_type: "gone", game_version: 1 }]);
    const refused = await deploy({ games });
    expect(refused.steps).toEqual(["tables", "games"]);
    expect(refused.error).toContain("game g1 (gone v1): type not installed");
    const allowed = await deploy({ games }, { allowOrphans: true });
    expect(allowed.steps).toEqual(REPEAT);
    expect(allowed.output).toContain("1 orphaned (allowed");
  });

  it("stops when the database can't be read, without naming it", async () => {
    const { steps, error } = await deploy({ tables: bad(`database ${DATABASE_ID}: not found`) });
    expect(steps).toEqual(["tables"]);
    expect(error).toContain("<database id>");
  });

  it("doesn't deploy when a migration fails", async () => {
    const { steps, error, check } = await deploy({ migrate: bad("duplicate column name") });
    expect(steps).toEqual(["tables", "games", "migrate"]);
    expect(error).toContain("duplicate column name");
    expect(check).not.toHaveBeenCalled();
  });

  it("does a first deploy on an empty database, sending the secrets as input only", async () => {
    const { calls, steps, output, error } = await deploy(
      { tables: EMPTY },
      { secrets: SECRETS },
      NEW,
    );
    expect(error).toBe("");
    expect(steps).toEqual(FIRST);
    expect(JSON.parse(calls[2]?.input ?? "")).toEqual(SECRETS);
    const seen = JSON.stringify(calls.map((call) => call.args)) + output;
    for (const secret of Object.values(SECRETS)) expect(seen).not.toContain(secret);
    expect(output).toContain("APP_SECRET, GMAIL_CLIENT_ID");
  });

  it("checks the secrets' form before anything else, without quoting them", async () => {
    const { steps, error } = await deploy({}, { secrets: { APP_SECRET: "hunter2" } });
    expect(steps).toEqual([]);
    expect(error).toContain("APP_SECRET");
    expect(error).not.toContain("hunter2");
  });

  it("refuses a dictionary the build doesn't have", async () => {
    const settings = testSettings({ DICTIONARIES_ENABLED: "enable, enabel" });
    const { steps, error } = await deploy({}, {}, {}, { settings });
    expect(steps).toEqual([]);
    expect(error).toContain('DICTIONARIES_ENABLED: "enabel" is not a built-in dictionary');
    expect(error).not.toContain('"enable"');
  });
});

describe("what a deploy would take over", () => {
  it.each<[string, Partial<Found>]>([
    ["a first deploy", NEW],
    ["a Worker whose PUBLIC_URL changed", { holder: null }],
  ])("%s: not a hostname that resolves, without --take-over-hostname", async (_, found) => {
    const options = { ...RESOLVES, secrets: SECRETS };
    const refused = await deploy({}, options, found);
    expect(refused.steps).toEqual([]);
    expect(refused.error).toMatch(/already resolves.*wildcard record.*--take-over-hostname/u);
    expect((await deploy({}, { ...options, takeOverHostname: true }, found)).error).toBe("");
    expect((await deploy({}, { secrets: SECRETS }, found)).error).toBe("");
  });

  it("not another Worker's hostname, whether or not it resolves", async () => {
    const found = { holder: "someone-elses" };
    const refused = await deploy({}, {}, found);
    expect(refused.steps).toEqual([]);
    expect(refused.error).toMatch(/another Worker \(someone-elses\).*--take-over-hostname/u);
    expect((await deploy({}, {}, found, { publicOutput: true })).error).not.toContain("someone");
    expect((await deploy({}, { takeOverHostname: true }, found)).error).toBe("");
  });

  it.each([null, "00000000-0000-4000-8000-00000000ffff"])(
    "not a Worker with another database (%s), without --replace-worker",
    async (databaseId) => {
      const found = { worker: { databaseId, secrets: [] } };
      const options = { secrets: SECRETS, takeOverHostname: true };
      const refused = await deploy({}, options, found);
      expect(refused.steps).toEqual([]);
      expect(refused.error).toContain("--replace-worker");
      expect((await deploy({}, { ...options, replaceWorker: true }, found)).error).toBe("");
    },
  );

  it("needs every secret, from the Worker or with the deploy, before it migrates", async () => {
    const { APP_SECRET, ...others } = SECRETS;
    const first = await deploy({}, { secrets: { APP_SECRET } }, NEW);
    expect(first.steps).toEqual([]);
    expect(first.error).toMatch(/--secrets-dir: GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET/u);
    const worker = { databaseId: DATABASE_ID, secrets: ["APP_SECRET"] };
    const repeat = await deploy({}, {}, { worker });
    expect(repeat.steps).toEqual([]);
    expect(repeat.error).not.toContain("APP_SECRET");
    expect((await deploy({}, { secrets: others }, { worker })).error).toBe("");
  });

  it("not a database by another name", async () => {
    const found = { databaseName: "example-production-db" };
    const refused = await deploy({}, {}, found);
    expect(refused.steps).toEqual([]);
    expect(refused.error).toMatch(/another database.*example-production-db/u);
    const inPublic = await deploy({}, {}, found, { publicOutput: true });
    expect(inPublic.error).not.toContain("production");
  });

  it("not a database with someone else's tables", async () => {
    const refused = await deploy({ tables: tables("d1_migrations", "customers") });
    expect(refused.steps).toEqual(["tables"]);
    expect(refused.error).toMatch(/none of this app's/u);
  });

  it("stops when Cloudflare can't say", async () => {
    const down = () => Promise.reject(new Error("no usable answer from Cloudflare"));
    const account = { hostnameHolder: down, worker: down, databaseName: down };
    const { steps, error } = await deploy({}, {}, {}, { account });
    expect(steps).toEqual([]);
    expect(error).toContain("no usable answer");
  });
});

describe("output in CI (08 §6)", () => {
  const noise = [
    '-  "ADMIN_EMAILS": "old-admin@example.com"',
    '-  "OTHER": "https://old.example.com"',
    "Account name: Someone's Account",
    "Authentication error [code: 10000]",
  ].join("\n");

  it("shows only the lines that can't be private, of a success and of a failure", async () => {
    const inPublic = { publicOutput: true };
    const passed = await deploy({ deploy: good(noise) }, {}, {}, inPublic);
    const failed = await deploy({ migrate: bad(noise) }, {}, {}, inPublic);
    for (const text of [passed.output, failed.error]) {
      expect(text).toContain("Authentication error [code: 10000]");
      expect(text).not.toMatch(/old|Someone/u);
    }
    expect(passed.output).toContain("0001_init.sql");
  });

  it("shows an operator the rest, without addresses", async () => {
    const { output } = await deploy({ deploy: good(noise) });
    expect(output).toContain("https://old.example.com");
    expect(output).not.toContain("old-admin@");
  });
});

describe("a rehearsal (--dry-run)", () => {
  const rehearse = (check: DeployOptions["check"]) => {
    const stop = vi.fn(() => Promise.resolve());
    const startLocal = vi.fn<DeployOptions["startLocal"]>(() =>
      Promise.resolve({
        origin: "http://127.0.0.1:1",
        output: () => `GAMES_WORDS: unknown rule set ${ACCOUNT_ID}`,
        stop,
      }),
    );
    const none = () => Promise.reject(new Error("a rehearsal asks Cloudflare nothing"));
    const account = { hostnameHolder: none, worker: none, databaseName: none };
    const options = { dryRun: true, secrets: SECRETS, startLocal, check };
    return { stop, startLocal, result: deploy({ tables: EMPTY }, options, {}, { account }) };
  };

  it("uses a local database, runs the Worker with stand-in secrets, and doesn't upload", async () => {
    const check = vi.fn<DeployOptions["check"]>(() => Promise.resolve());
    const { stop, startLocal, result } = rehearse(check);
    const { calls, steps, error } = await result;
    expect(error).toBe("");
    expect(steps).toEqual(FIRST);
    expect(calls.flatMap((call) => call.args)).not.toContain("--remote");
    expect(calls[0]?.args).toContain("--local");
    expect(calls[2]?.args).toContain("--dry-run");
    const { secrets } = startLocal.mock.calls[0]?.[0] ?? {};
    expect(Object.keys(secrets ?? {}).sort()).toEqual(Object.keys(SECRETS).sort());
    expect(JSON.stringify(secrets)).not.toContain("hunter2");
    expect(check.mock.calls.map(([origin]) => origin)).toEqual(["http://127.0.0.1:1"]);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("fails when the Worker doesn't work with the settings, saying what it logged", async () => {
    const { stop, result } = rehearse(() => Promise.reject(new Error("/api/health answered 500")));
    const { steps, error } = await result;
    expect(steps).toEqual(["tables", "migrate"]);
    expect(error).toMatch(
      /\/api\/health answered 500\nGAMES_WORDS: unknown rule set <account id>/u,
    );
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe("runMigrations", () => {
  const run = async (answers: Parameters<typeof context>[0], found: Partial<Found> = {}) => {
    const given = context(answers, found);
    return outcome(given, runMigrations(given.subject));
  };

  it("only applies the migrations", async () => {
    const { steps, error } = await run({});
    expect(error).toBe("");
    expect(steps).toEqual(["tables", "migrate"]);
    expect((await run({ tables: EMPTY })).error).toBe("");
  });

  it("refuses another database, by its name or its tables", async () => {
    expect((await run({}, { databaseName: "another" })).steps).toEqual([]);
    expect((await run({ tables: tables("customers") })).steps).toEqual(["tables"]);
  });
});
