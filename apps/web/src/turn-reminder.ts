/**
 * The dismissal record of the game list's turn reminder (07 §4, alpha A27): how many times this
 * device's person said "Not now", and when last. After a dismissal the reminder may return 7 days
 * later; after the third it never does. The key sits outside the `ym.game.` prefix, so it survives
 * sign-out (06 §4), and every read and write is guarded: with storage unavailable the reminder is
 * allowed again on the next load and nothing breaks.
 */
const KEY = "ym.turn-reminder";

/** How long a dismissal holds the reminder back. */
export const REMINDER_PAUSE_MS = 7 * 24 * 60 * 60 * 1000;
/** After this many dismissals the reminder stays away. */
const REMINDER_MAX_DISMISSALS = 3;

interface Dismissals {
  readonly count: number;
  readonly last: number;
}

function read(): Dismissals {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "null");
    if (typeof parsed === "object" && parsed !== null) {
      const { count, last } = parsed as { count?: unknown; last?: unknown };
      if (
        typeof count === "number" &&
        Number.isInteger(count) &&
        count >= 0 &&
        typeof last === "number" &&
        Number.isFinite(last)
      ) {
        return { count, last };
      }
    }
  } catch {
    // Storage unavailable or not ours: nothing recorded.
  }
  return { count: 0, last: 0 };
}

/** Whether the dismissal record lets the reminder show at `now` (milliseconds). */
export function reminderAllowed(now: number): boolean {
  const { count, last } = read();
  if (count === 0) return true;
  if (count >= REMINDER_MAX_DISMISSALS) return false;
  // A `last` in the future (a clock set back) counts as elapsed: nothing may hold it back for good.
  return last > now || now - last >= REMINDER_PAUSE_MS;
}

/** Records a dismissal at `now`. */
export function dismissReminder(now: number): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ count: read().count + 1, last: now }));
  } catch {
    // Storage unavailable: the reminder is gone for this page view and may return on the next.
  }
}

/** Records that the person turned something on: the reminder never returns on this device. */
export function settleReminder(now: number): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ count: REMINDER_MAX_DISMISSALS, last: now }));
  } catch {
    // Storage unavailable: the account or device state itself hides the reminder from now on.
  }
}
