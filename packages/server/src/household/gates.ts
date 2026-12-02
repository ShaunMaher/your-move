/**
 * The household gates (docs/spec/06-auth.md §9.2, 05 §Households and child profiles), checked in
 * this order, after every id the request names has been resolved against the viewer's own
 * household:
 *
 * - **onboarded**: an onboarded account, a re-prompted one included (`403 ONBOARDING_REQUIRED`);
 * - **adult** (an action that adds a child or widens who can reach one): an onboarded account that
 *   isn't re-prompted, a current adult confirmation (`403 ADULT_CONFIRMATION_REQUIRED`), the
 *   consent of the child concerned to the current wording (`403 CONSENT_REQUIRED`), and the
 *   household step-up: the session's 10-minute window (for a pairing code also a sign-in in the
 *   last 15 minutes), or a `stepUpCode` of the route's purpose, whose verification opens the
 *   window (`403 STEP_UP_REQUIRED` without one, `400 INVALID_CODE` for a wrong, expired or
 *   other-purpose one);
 * - **open** (reading and restricting): nothing beyond the session.
 *
 * A request carrying several changes takes the strictest gate among the fields it sends.
 */
import { CHILD_CONSENT_VERSION } from "@your-move/shared";
import type { Context } from "hono";

import { adultConfirmed } from "../accounts/children.js";
import { needsOnboarding } from "../accounts/onboarding.js";
import { clientBucketsOf } from "../auth/client-buckets.js";
import { verifyCode } from "../auth/otp.js";
import type { Subkeys } from "../crypto/subkeys.js";
import type { HouseholdPurpose } from "../email/templates.js";
import { ApiError } from "../http/api-error.js";
import type { AppEnv, Platform } from "../platform.js";

/** How long a verified household code lets the session make adult changes (06 §9.2). */
const HOUSEHOLD_WINDOW_MS = 10 * 60_000;

/** How recent a sign-in stands in for the step-up of a pairing code (06 §9.2). */
const RECENT_SIGN_IN_MS = 15 * 60_000;

export type Gate = "open" | "onboarded" | "adult";

const STRICTNESS: Readonly<Record<Gate, number>> = { open: 0, onboarded: 1, adult: 2 };

/** The strictest of the gates a request's fields need (06 §9.2). */
export function strictest(gates: readonly Gate[]): Gate {
  return gates.reduce<Gate>(
    (most, gate) => (STRICTNESS[gate] > STRICTNESS[most] ? gate : most),
    "open",
  );
}

/** What an **adult** gate needs to know besides the session. */
export interface AdultAction {
  readonly purpose: HouseholdPurpose;
  readonly stepUpCode: string | undefined;
  /**
   * The consent version stored for the child the action is about, or `undefined` when no child's
   * consent applies (creating a child, renewing the consent itself).
   */
  readonly consentVersion?: string | null;
  /**
   * Whether a sign-in in the last 15 minutes is proof enough (making a pairing code, 06 §9.2): the
   * session's `created_at`, since a person's session is only ever made by a sign-in code.
   */
  readonly recentSignIn?: boolean;
}

export interface GateDeps {
  readonly platform: Platform;
  readonly keys: () => Promise<Subkeys>;
}

/** Whether a stored consent was given to the current wording (06 §9.2). */
function consentCurrent(version: string | null): boolean {
  return version === CHILD_CONSENT_VERSION;
}

/**
 * Passes the request through `gate`, or throws the refusal. For an **adult** gate, `action` says
 * which step-up purpose and which child's consent apply.
 */
export async function passGate(
  deps: GateDeps,
  c: Context<AppEnv>,
  gate: Gate,
  action?: AdultAction,
): Promise<void> {
  if (gate === "open") return;
  const { platform } = deps;
  const { config } = platform;
  const { user, session } = c.get("session");
  if (needsOnboarding(user, config.minAge)) throw ApiError.of("ONBOARDING_REQUIRED");
  if (gate === "onboarded") return;
  if (action === undefined || config.childProfiles === null) {
    throw new Error("an adult gate needs its action and child profiles on");
  }
  if (!adultConfirmed(user, config.childProfiles.adultAge)) {
    throw ApiError.of("ADULT_CONFIRMATION_REQUIRED");
  }
  if (action.consentVersion !== undefined && !consentCurrent(action.consentVersion)) {
    throw ApiError.of("CONSENT_REQUIRED");
  }
  const now = platform.now().getTime();
  // Inside the window nothing more is asked, and nothing extends it (06 §9.2).
  const until = session.householdStepUpUntil;
  if (until !== null && now < until) return;
  if (action.recentSignIn === true && now - session.createdAt <= RECENT_SIGN_IN_MS) return;
  if (action.stepUpCode === undefined) throw ApiError.of("STEP_UP_REQUIRED");
  // An adult has an address: a session without one never passed the adult confirmation.
  if (user.email === null) throw ApiError.of("ADULT_CONFIRMATION_REQUIRED");
  const keys = await deps.keys();
  const buckets = await clientBucketsOf(platform, c, keys);
  if (buckets === null) throw ApiError.of("BAD_REQUEST");
  const outcome = await verifyCode(
    { repos: platform.repos, config, keys, log: platform.log, now },
    user.email,
    action.purpose,
    action.stepUpCode,
    buckets,
  );
  if (outcome === "limited") throw ApiError.of("RATE_LIMITED");
  if (outcome === "invalid") throw ApiError.of("INVALID_CODE");
  // The window starts at the verification and is never extended by use (04, 06 §9.2).
  await platform.repos.sessions.openHouseholdWindow(user.id, session.id, now + HOUSEHOLD_WINDOW_MS);
}
