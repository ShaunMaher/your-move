/**
 * How a screen opens Send feedback (07 §1, alpha A28): its own route **pattern** (`/g/:id`, never
 * the path with the game's id) and, from a game's menu, the problem kind already chosen, carried
 * in the history entry's state, never in the URL, so no id, query or join-link token is sent.
 */

export const FEEDBACK_PATH = "/feedback";

/**
 * The route patterns of the screens that open feedback (07 §1), one place for each: a game's
 * screen is `/g/<id>` (App's routing), sent with its id left out (review A28-P-5).
 */
export const SCREEN = { home: "/", settings: "/settings", game: "/g/:id" } as const;

/** What a screen may say it is: the same grammar the server accepts (05 §Feedback). */
const PATTERN = /^\/$|^(?:\/:?[a-z][a-z-]{0,23}){1,4}$/u;

export interface FeedbackEntry {
  /** The route pattern of the screen it was opened from. */
  readonly from: string;
  /** "Something's not working" chosen already. */
  readonly bug?: true;
}

/** The history state that opens feedback from `from`. */
export function feedbackState(from: string, bug = false): { readonly feedback: FeedbackEntry } {
  return { feedback: bug ? { from, bug: true } : { from } };
}

/**
 * Where the open feedback screen was opened from, read from the history entry's state: `null` when
 * it was reached any other way (typed, a new tab), or the state isn't one this app wrote.
 */
export function readFeedbackEntry(state: unknown): FeedbackEntry | null {
  if (typeof state !== "object" || state === null || !("feedback" in state)) return null;
  const entry: unknown = state.feedback;
  if (typeof entry !== "object" || entry === null || !("from" in entry)) return null;
  const { from } = entry;
  if (typeof from !== "string" || from.length > 64 || !PATTERN.test(from)) return null;
  return "bug" in entry && entry.bug === true ? { from, bug: true } : { from };
}
