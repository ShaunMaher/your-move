/**
 * The Workers deploy jobs in .gitlab-ci.yml hold a Cloudflare token, so what they may do is fixed
 * by docs/spec/11-engineering.md §9 and 08 §6. This keeps the jobs to it.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Need {
  readonly job: string;
  readonly artifacts: boolean;
}
interface Job {
  readonly extends?: string;
  readonly script?: readonly string[];
  readonly before_script?: readonly string[];
  readonly cache?: unknown;
  readonly needs?: readonly (string | Need)[];
  readonly rules?: readonly { if?: string; when?: string; allow_failure?: boolean }[];
  readonly environment?: { name: string };
  readonly resource_group?: string;
  readonly variables?: Readonly<Record<string, string>>;
}

const pipeline = parse(
  readFileSync(new URL("../../../.gitlab-ci.yml", import.meta.url), "utf8"),
) as Readonly<Record<string, Job>>;
const template = pipeline[".deploy"] ?? {};

describe.each(["beta", "production"])("deploy:%s", (environment) => {
  const job = { ...template, ...pipeline[`deploy:${environment}`] };
  const commands = [...(job.before_script ?? []), ...(job.script ?? [])].join("\n");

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

  it("never names the token on a command line", () => {
    expect(commands).not.toContain("CLOUDFLARE_API_TOKEN");
  });

  it("waits for every gate the packages wait for, and fetches only the builds", () => {
    const needs = (job.needs ?? []) as readonly Need[];
    const gates = (pipeline["publish:packages"]?.needs ?? []) as readonly string[];
    expect(needs.map((need) => need.job)).toEqual(expect.arrayContaining([...gates]));
    expect(needs.filter((need) => need.artifacts).map((need) => need.job)).toEqual([
      "build:app",
      "build:deployer",
    ]);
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
