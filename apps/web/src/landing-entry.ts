/**
 * How the landing page opens the privacy page (07 §1, alpha A31): the history entry's state says
 * where it came from, so Back returns there rather than to sign-in. Plain data, never in the URL.
 */

/** The state of the history entry the landing page's Privacy link pushes. */
export const FROM_LANDING = { from: "landing" } as const;

/** Whether a history entry's state says the person opened it from the landing page. */
export function cameFromLanding(state: unknown): boolean {
  return typeof state === "object" && state !== null && "from" in state && state.from === "landing";
}
