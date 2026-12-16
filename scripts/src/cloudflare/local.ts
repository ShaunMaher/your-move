/**
 * Runs the built Worker on this machine for a rehearsal (`pnpm cf:deploy --dry-run`, 09 §3): the
 * settings that only the Worker itself checks, a game's own above all, then fail here rather than
 * after they replaced a working deployment. It runs in workerd, apart from this process, and is
 * given stand-ins for the secrets and no Cloudflare credential.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { wranglerBin } from "./wrangler.js";

interface LocalWorker {
  readonly origin: string;
  /** What it has printed so far, its own log lines included. */
  readonly output: () => string;
  readonly stop: () => Promise<void>;
}

interface LocalOptions {
  /** The generated configuration; the stand-in secrets are written beside it. */
  readonly config: string;
  /** Where the rehearsal's local database is. */
  readonly persistTo: string;
  readonly secrets: Readonly<Record<string, string>>;
}

export type StartLocal = (options: LocalOptions) => Promise<LocalWorker>;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") reject(new Error("no free port"));
        else resolve(address.port);
      });
    });
  });
}

export function localWorker(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): StartLocal {
  return async ({ config, persistTo, secrets }) => {
    writeFileSync(
      join(dirname(config), ".dev.vars"),
      Object.entries(secrets)
        .map(([name, value]) => `${name}='${value}'\n`)
        .join(""),
      { mode: 0o600 },
    );
    const port = await freePort();
    const inherited = Object.entries(env).filter(([name]) => !/^(?:CLOUDFLARE|CF)_/u.test(name));
    const child = spawn(
      process.execPath,
      [
        ...[wranglerBin(root, env), "dev", "--config", config, "--no-bundle", "--local"],
        ...["--ip", "127.0.0.1", "--port", String(port), "--persist-to", persistTo],
        ...["--inspector-port", String(await freePort()), "--show-interactive-dev-session=false"],
      ],
      {
        // A process group of its own, so workerd stops with it.
        detached: true,
        env: {
          ...Object.fromEntries(inherited),
          WRANGLER_SEND_METRICS: "false",
          FORCE_COLOR: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    const keep = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => {
        resolve();
      });
      child.once("error", (error) => {
        output += error.message;
        resolve();
      });
    });
    return {
      origin: `http://127.0.0.1:${String(port)}`,
      output: () => stripVTControlCharacters(output),
      stop: async () => {
        if (child.pid !== undefined && child.exitCode === null) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // It ended by itself meanwhile.
          }
        }
        await closed;
      },
    };
  };
}
