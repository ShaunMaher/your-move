import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";

import { deployPaths, wranglerConfig } from "./config.js";
import { ACCOUNT_ID, DATABASE_ID, testSettings } from "./test-support.js";

const paths = deployPaths(fileURLToPath(new URL("../../../", import.meta.url)));
const toml = readFileSync(paths.example, "utf8");
const example = parse(toml);
const config = wranglerConfig(toml, testSettings(), paths);

describe("wranglerConfig (09 §3)", () => {
  it("sets only what is the deployment's own", () => {
    expect(config).toEqual({
      ...example,
      name: "example-beta",
      account_id: ACCOUNT_ID,
      main: paths.main,
      routes: [{ pattern: "beta.example.org", custom_domain: true }],
      assets: { ...(example["assets"] as object), directory: paths.assets },
      d1_databases: [
        {
          binding: "DB",
          database_name: "example-beta-db",
          database_id: DATABASE_ID,
          migrations_dir: paths.migrations,
        },
      ],
      vars: testSettings().vars,
      secrets: { required: testSettings().requiredSecrets },
    });
  });

  it("serves only the custom domain", () => {
    expect(config).toMatchObject({ workers_dev: false, preview_urls: false });
  });

  it("uses nothing the Workers Free plan doesn't have", () => {
    for (const key of ["limits", "logpush", "durable_objects", "r2_buckets", "queues"]) {
      expect(config).not.toHaveProperty(key);
    }
    expect((config["triggers"] as { crons: string[] }).crons).toHaveLength(2);
  });

  it("keeps Cloudflare's own record of each request out of the logs (09 §5)", () => {
    expect(config["observability"]).toEqual({
      enabled: true,
      redact_query_string: true,
      logs: { enabled: true, invocation_logs: false },
      traces: { enabled: false },
    });
  });

  it("refuses an example without exactly the database binding the Worker reads", () => {
    const renamed = toml.replace('binding = "DB"', 'binding = "OTHER"');
    expect(() => wranglerConfig(renamed, testSettings(), paths)).toThrow(/exactly one D1/u);
  });
});
