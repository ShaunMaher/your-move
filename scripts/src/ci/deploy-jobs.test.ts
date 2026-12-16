/**
 * The Workers deploy jobs in .gitlab-ci.yml hold a Cloudflare token, so what they may do is fixed
 * by docs/spec/11-engineering.md §9 and 08 §6. This keeps the jobs to it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Need {
  readonly job: string;
  readonly artifacts: boolean;
}
interface Rule {
  readonly if?: string;
  readonly when?: string;
  readonly allow_failure?: boolean;
}
interface Job {
  readonly extends?: string | readonly string[];
  readonly stage?: string;
  readonly artifacts?: unknown;
  readonly allow_failure?: { readonly exit_codes?: number };
  readonly script?: readonly string[];
  readonly before_script?: readonly string[];
  readonly cache?: unknown;
  readonly needs?: readonly (string | Need)[];
  readonly rules?: readonly Rule[];
  readonly environment?: { name: string };
  readonly resource_group?: string;
  readonly variables?: Readonly<Record<string, string>>;
}

const pipeline = parse(
  readFileSync(new URL("../../../.gitlab-ci.yml", import.meta.url), "utf8"),
) as Readonly<Record<string, Job>>;
/** A job with what it extends, as GitLab merges them (a later template wins). */
function resolved(name: string): Job {
  const job = pipeline[name] ?? {};
  const parents = [job.extends ?? []].flat().map(resolved);
  const merged = Object.assign({}, ...parents, job) as Job;
  const variables = [...parents, job].map((part) => part.variables ?? {});
  return { ...merged, variables: Object.assign({}, ...variables) as Record<string, string> };
}

const commandsOf = (job: Job): string =>
  [...(job.before_script ?? []), ...(job.script ?? [])].flat().join("\n");

/** Whether a push to main runs the job: the first rule that matches decides. */
function runsOnMain({ rules = [] }: Job): boolean {
  const rule = rules.find(
    (candidate) =>
      candidate.if === undefined || candidate.if === "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH",
  );
  return rule !== undefined && rule.when !== "never";
}

describe.each(["beta", "production"])("deploy:%s", (environment) => {
  const job = resolved(`deploy:${environment}`);
  const commands = commandsOf(job);

  it("runs in its own environment, one deploy at a time", () => {
    expect(job.extends).toBe(".deploy");
    expect(job.environment?.name).toBe(environment);
    expect(job.resource_group).toBe(`workers-${environment}`);
  });

  it("installs nothing, restores no cache and runs no game code", () => {
    expect(commands).toContain("node scripts/dist/deploy/cloudflare.mjs deploy");
    expect(commands).not.toMatch(/\b(?:pnpm|npm|npx|tsx|install|games:verify)\b/u);
    expect(job.cache).toBeUndefined();
    expect(job.variables?.["GIT_STRATEGY"]).toBe("clone");
  });

  it("never takes over another's hostname or Worker: that is for a person to say", () => {
    expect(commands).not.toMatch(/--(?:take-over-hostname|replace-worker|allow-orphans)/u);
  });

  it("never names the token on a command line", () => {
    expect(commands).not.toContain("CLOUDFLARE_API_TOKEN");
  });

  it("waits for every job main runs before publishing, and fetches only the builds", () => {
    const stages = (pipeline as unknown as { stages: readonly string[] }).stages;
    const before = stages.slice(0, stages.indexOf("publish"));
    // The container images (build:image:*) are the Docker deployment's.
    const gates = Object.keys(pipeline).filter((name) => {
      const gate = resolved(name);
      return (
        !name.startsWith(".") &&
        before.includes(gate.stage ?? "") &&
        runsOnMain(gate) &&
        !name.startsWith("build:image:")
      );
    });
    expect(gates).toEqual(expect.arrayContaining(["validate", "e2e", "security:dependencies"]));
    const needs = (job.needs ?? []) as readonly Need[];
    expect(needs.map((need) => need.job).sort()).toEqual(gates.sort());
    expect(needs.filter((need) => need.artifacts).map((need) => need.job)).toEqual([
      "build:app",
      "build:deployer",
    ]);
  });
});

describe("what the deploy jobs run is made without game code (08 §6)", () => {
  it("build:deployer installs without scripts, from no cache and no other job's files", () => {
    const job = resolved("build:deployer");
    const commands = commandsOf(job);
    expect(commands).toContain("pnpm install --frozen-lockfile --ignore-scripts");
    expect(commands.match(/pnpm install/gu)).toHaveLength(1);
    expect(commands).not.toMatch(/games:|pnpm build|cloudflare\.mjs/u);
    expect(job.cache).toEqual([]);
    expect(job.variables?.["GIT_STRATEGY"]).toBe("clone");
    for (const need of job.needs ?? []) expect(need).toMatchObject({ artifacts: false });
    const { scripts } = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(scripts["cf:bundle"]).toBe("tsx scripts/src/bin/cf-bundle.ts");
  });

  it("rehearse:deploy uses it without being able to change it", () => {
    const job = resolved("rehearse:deploy");
    expect(commandsOf(job)).toContain("cloudflare.mjs deploy --dry-run");
    expect(job.needs).toEqual(["build:app", "build:deployer"]);
    expect(job.artifacts).toBeUndefined();
    expect(job.cache).toBeUndefined();
  });
});

describe("deploy:beta from a pipeline that finishes late", () => {
  /** Runs the job's own script with stand-ins for git and node; `tip` is what git prints. */
  const deploys = (tip: string) => {
    const directory = mkdtempSync(join(tmpdir(), "deploy-job-"));
    try {
      const stand = (name: string, body: string) => {
        writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      };
      stand("git", `printf '%s' '${tip}'`);
      stand("node", "echo deployed");
      const script = (pipeline["deploy:beta"]?.script ?? []).join("\n");
      const { status, stdout } = spawnSync("sh", ["-e", "-c", script], {
        encoding: "utf8",
        env: {
          PATH: `${directory}:${process.env["PATH"] ?? ""}`,
          CI_DEFAULT_BRANCH: "main",
          CI_COMMIT_SHA: "abc",
        },
      });
      return { status, deployed: stdout.includes("deployed") };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it("deploys only the tip of main", () => {
    expect(deploys("abc\trefs/heads/main\n")).toEqual({ status: 0, deployed: true });
    expect(deploys("def\trefs/heads/main\n")).toEqual({ status: 75, deployed: false });
  });

  it("fails when it can't tell", () => {
    expect(deploys("")).toEqual({ status: 1, deployed: false });
  });

  it("counts as passed only for that reason", () => {
    expect(pipeline["deploy:beta"]?.allow_failure).toEqual({ exit_codes: 75 });
  });
});

describe("when each deploys", () => {
  it("beta: from the default branch, and only once DEPLOY_BETA is set", () => {
    expect(pipeline["deploy:beta"]?.rules).toEqual([
      { if: '$CI_PIPELINE_SOURCE == "schedule"', when: "never" },
      { if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $DEPLOY_BETA == "true"' },
    ]);
  });

  it("production: by hand, from protected v* tags, never holding up the pipeline", () => {
    expect(pipeline["deploy:production"]?.rules).toEqual([
      { if: '$CI_PIPELINE_SOURCE == "schedule"', when: "never" },
      {
        if: '$CI_COMMIT_TAG =~ /^v/ && $CI_COMMIT_REF_PROTECTED == "true"',
        when: "manual",
        allow_failure: true,
      },
    ]);
  });
});
