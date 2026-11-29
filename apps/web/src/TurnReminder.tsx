import type { ApiClient } from "@your-move/api-client";
import { useEffect, useRef, useState } from "react";

import { type Me, saveEmailNudges } from "./auth-api.js";
import { type PushChange, pushState, type PushState, turnOnPush } from "./push.js";
import { Link } from "./router.js";
import { Problem } from "./screens/Problem.js";
import { dismissReminder, reminderAllowed, settleReminder } from "./turn-reminder.js";

interface TurnReminderProps {
  readonly api: ApiClient;
  readonly me: Me;
  /** The instance's VAPID public key; without one it sends no pushes. */
  readonly pushKey: string | undefined;
  /** Whether the list shows an active game waiting for this person. */
  readonly hasTurn: boolean;
  readonly onMeChanged: (me: Me) => void;
  readonly onSessionLost: () => void;
}

const PUSH_PROBLEMS: Partial<Record<PushChange, string>> = {
  offline: "You seem to be offline. Try again.",
  failed: "Couldn't turn notifications on. Please try again.",
};

/** Focus goes to the screen's heading when the button that had it is gone (07 §4). */
function focusHeading(): void {
  document.querySelector("h1")?.focus({ preventScroll: true });
}

/**
 * The inline reminder at the top of the game list for a person with a turn waiting and no way of
 * hearing about it (07 §4, alpha A27). It never takes focus and never blocks the list.
 */
export function TurnReminder({
  api,
  me,
  pushKey,
  hasTurn,
  onMeChanged,
  onSessionLost,
}: TurnReminderProps) {
  const [push, setPush] = useState<PushState | "checking">("checking");
  // Read once: a dismissal record changes only through this component.
  const [allowed, setAllowed] = useState(() => reminderAllowed(Date.now()));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    void pushState(pushKey).then((found) => {
      if (live) setPush(found);
    });
    return () => {
      live = false;
    };
  }, [pushKey]);

  const confirm = (text: string) => {
    settleReminder(Date.now());
    setConfirmation(text);
    focusHeading();
  };

  function enablePush() {
    if (pending || pushKey === undefined) return;
    setPending(true);
    setError(null);
    // Straight from the tap: the permission prompt needs it (iOS).
    void turnOnPush(api, pushKey).then((change) => {
      if (!mounted.current) return;
      setPending(false);
      if (change === "unauthenticated") onSessionLost();
      else if (change === "on") {
        setPush("on");
        confirm("Notifications are on for this device. We'll tell you when it's your turn.");
      } else if (change === "denied") setPush("denied");
      else setError(PUSH_PROBLEMS[change] ?? null);
    });
  }

  function enableEmail() {
    if (pending) return;
    setPending(true);
    setError(null);
    void saveEmailNudges(api, true).then((outcome) => {
      if (!mounted.current) return;
      setPending(false);
      if (outcome.ok) {
        onMeChanged(outcome.data);
        confirm(
          "We'll email you when a game has waited a day for your move. You can turn this off in Settings.",
        );
      } else if (outcome.failure === "unauthenticated") onSessionLost();
      else {
        setError(
          outcome.failure === "offline"
            ? "You seem to be offline. Your setting wasn't saved. Try again."
            : "Your setting wasn't saved. Please try again.",
        );
      }
    });
  }

  function notNow() {
    dismissReminder(Date.now());
    setAllowed(false);
    focusHeading();
  }

  const show =
    !me.needsOnboarding &&
    hasTurn &&
    allowed &&
    confirmation === null &&
    push !== "checking" &&
    push !== "on" &&
    !me.settings.emailNudges;

  return (
    <>
      <div role="status" className={confirmation === null ? undefined : "card"}>
        {confirmation}
      </div>
      {show ? (
        <aside className="card stack turn-reminder" aria-labelledby="turn-reminder-heading">
          <h3 id="turn-reminder-heading">You won&apos;t hear when it&apos;s your turn</h3>
          <p>
            You have a game waiting for you, and nothing will tell you when the next one is. Pick a
            way to hear about it.
          </p>
          {push === "denied" ? (
            <p className="hint">Notifications are blocked for this site.</p>
          ) : null}
          <div className="row">
            {push === "off" && pushKey !== undefined ? (
              <button type="button" className="button" disabled={pending} onClick={enablePush}>
                Turn on notifications
              </button>
            ) : null}
            {push === "needs-install" ? (
              <Link to="/install" className="button">
                Add to Home Screen
              </Link>
            ) : null}
            {me.email === null ? null : (
              <button type="button" className="button" disabled={pending} onClick={enableEmail}>
                Email me instead
              </button>
            )}
            <button type="button" className="button secondary" disabled={pending} onClick={notNow}>
              Not now
            </button>
          </div>
          {me.email === null ? null : (
            <p className="hint">
              Emails: about a new invitation, and when a game has waited a day for your move, at
              most once a day for each game. Every email has a link to turn this off.
            </p>
          )}
          <Problem id="turn-reminder-problem" message={error} />
        </aside>
      ) : null}
    </>
  );
}
