/** Shared helpers for the repository's command-line scripts. */
import { fileURLToPath } from "node:url";

/** The repository root. */
export const ROOT_DIR = fileURLToPath(new URL("../../../", import.meta.url));

/** Prints problems and exits non-zero. */
export function fail(command: string, problems: readonly string[]): never {
  console.error(`${command}: failed\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  process.exit(1);
}

/** Runs an async main, reporting errors as a failure of `command`. */
export function run(command: string, main: () => Promise<void>): void {
  Promise.resolve()
    .then(main)
    .catch((error: unknown) => {
      fail(command, [error instanceof Error ? error.message : String(error)]);
    });
}
