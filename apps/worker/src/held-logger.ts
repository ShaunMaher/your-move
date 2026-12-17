/**
 * A logger that holds what is logged while the app is built (docs/spec/09-operations.md §3): at
 * global scope the clock reads 1970 and no request's log collects the line. The first request to use
 * the app releases the lines, which are written, and timed, then.
 */
import type { Logger } from "@your-move/server";

export interface HeldLogger extends Logger {
  /** Writes what is held. From then on nothing is held: lines are written as they are logged. */
  release(): void;
}

export function heldLogger(log: Logger): HeldLogger {
  let held: (() => void)[] | null = [];
  const write =
    (level: keyof Logger): Logger[typeof level] =>
    (msg, fields) => {
      if (held === null) log[level](msg, fields);
      else
        held.push(() => {
          log[level](msg, fields);
        });
    };
  return {
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
    release() {
      const lines = held ?? [];
      held = null;
      for (const line of lines) line();
    },
  };
}
