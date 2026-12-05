/**
 * A child's devices in Settings › Household (07 §1, 06 §9.4, §9.9; alpha A34): **Sign in a device**
 * (a pairing code in large type, two groups of five, with its countdown, the instructions, the
 * `/pair` address as a fallback, and **Use this device for <name>**), and the signed-in devices,
 * each named by a short label from its user agent, with Sign out and Sign out everywhere, which the reduced Household keeps too. Both are sheets
 * that rise from the bottom edge, their controls under what they are about (07 §5).
 */
import type { ApiClient } from "@your-move/api-client";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import type { Me } from "../auth-api.js";
import { childModeOf, childNotice } from "../child-mode.js";
import { deviceLabel } from "../device-label.js";
import { Dialog } from "../Dialog.js";
import {
  type Child,
  type ChildDevice,
  createPairingCode,
  listChildDevices,
  type PairingCode,
  signOutChildDevice,
  signOutChildDevices,
} from "../household-api.js";
import { groupedPairingCode, pairThisDevice } from "../pairing.js";
import { shortDate, timeOfDay } from "../text.js";
import { CodeField, OFFLINE, problemOf, SOMETHING_WRONG, useAdultAction } from "./adult-action.js";
import { Problem } from "./Problem.js";

/** "9:41" left until `expiresAt`, or null once it has passed. */
function remaining(expiresAt: number, now: number): string | null {
  const seconds = Math.ceil((expiresAt - now) / 1000);
  if (seconds <= 0) return null;
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The time now, once a second while `running`. */
function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [running]);
  return now;
}

/**
 * Sign in a device for one child (06 §9.4): an **adult** action, so it may ask for the emailed
 * `child_pair` code first. The code is shown here only, never stored, and gone with the sheet.
 */
export function SignInDevice({
  api,
  appName,
  email,
  child,
  onHandedOver,
  onClose,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly appName: string;
  readonly email: string | null;
  readonly child: Child;
  /** **Use this device** signed this device in as the child: its account, or null if unread. */
  readonly onHandedOver: (me: Me | null) => void;
  readonly onClose: () => void;
  readonly onSessionLost: () => void;
}) {
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [handing, setHanding] = useState<"no" | "confirm" | "pending">("no");
  const [handed, setHanded] = useState<{ readonly me: Me | null } | null>(null);
  const [handProblem, setHandProblem] = useState<string | null>(null);
  const action = useAdultAction(
    api,
    "child_pair",
    (code) => createPairingCode(api, child.id, code),
    setPairing,
    onSessionLost,
  );
  const problemId = useId();
  const now = useClock(pairing !== null);
  const left = pairing === null ? null : remaining(pairing.expiresAt, now);
  const name = child.displayName;

  // The first code is asked for as the sheet opens; inside the window or 15 minutes after signing
  // in, the server makes it at once.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void action.submit();
  }, [action]);

  function newCode() {
    setPairing(null);
    setHanding("no");
    void action.submit();
  }

  async function handOver() {
    if (pairing === null || handing === "pending") return;
    setHanding("pending");
    setHandProblem(null);
    const outcome = await pairThisDevice(api, pairing.code);
    if (outcome.ok) {
      setPairing(null);
      setHanded({ me: outcome.data });
      return;
    }
    setHanding("confirm");
    setHandProblem(
      outcome.failure === "offline"
        ? OFFLINE
        : outcome.failure === "invalid-code" || outcome.failure === "rejected"
          ? "That code has expired or been used. Make a new one."
          : SOMETHING_WRONG,
    );
  }

  if (handed !== null) {
    // This device is the child's now: the child is told what the notice says (06 §9.8).
    return (
      <Dialog title={`Hi, ${name}`} variant="drawer" dismissible={false} onClose={() => undefined}>
        <p>{childNotice(childModeOf(handed.me)?.adultName ?? null)}</p>
        <button
          type="button"
          className="button"
          onClick={() => {
            onHandedOver(handed.me);
          }}
        >
          Start playing
        </button>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={`Sign in a device for ${name}`}
      variant="drawer"
      dismissible={!action.pending && handing !== "pending"}
      onClose={onClose}
    >
      {pairing === null ? (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void action.submit();
          }}
          noValidate
        >
          {action.step === "code" ? (
            <CodeField
              email={email}
              code={action.code}
              onCode={action.setCode}
              onResend={() => void action.resend()}
              pending={action.pending}
              problemId={problemId}
            />
          ) : action.pending ? (
            <p role="status">Making a code…</p>
          ) : null}
          <Problem id={problemId} message={action.problem} />
          <div className="row">
            {action.step === "code" || action.problem !== null ? (
              <button
                type="submit"
                className="button"
                disabled={action.pending || (action.step === "code" && action.code === "")}
              >
                {action.pending ? "Making a code…" : "Make a code"}
              </button>
            ) : null}
            <button
              type="button"
              className="button secondary"
              disabled={action.pending}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="stack">
          <p>
            Open {appName} on your child&apos;s device (the Home Screen app, if it&apos;s
            installed), tap &apos;Signing in a child?&apos; and type this code. Nobody else should
            see it.
          </p>
          <p className="pairing-code">{groupedPairingCode(pairing.code)}</p>
          {/* The ticking countdown is for the eye; a screen reader hears when the code stops
              working once, and once more when it has (A34 review P-2). */}
          <p aria-hidden="true">
            {left === null ? "This code has expired." : `The code works for ${left} more.`}
          </p>
          <p role="status" className="visually-hidden">
            {left === null
              ? "This code has expired."
              : `Works until ${timeOfDay(pairing.expiresAt)}.`}
          </p>
          {/* The page's own origin: `GET /api/v1/config` carries no PUBLIC_URL (07 §1). */}
          <p className="hint">
            No app on that device? Open {window.location.origin}/pair in its browser.
          </p>
          {handing === "no" ? null : (
            <div className="stack" role="group" aria-labelledby={`${problemId}-hand`}>
              <p id={`${problemId}-hand`}>
                This signs you out of this device and signs {name} in. You&apos;ll need to sign in
                again to use {appName} yourself here. If your email is open on this device, sign out
                of it too: anyone who can read it could sign in as you.
              </p>
              <Problem id={`${problemId}-hand-problem`} message={handProblem} />
            </div>
          )}
          <div className="stack">
            {left === null ? (
              <button type="button" className="button" onClick={newCode}>
                Make a new code
              </button>
            ) : handing === "no" ? (
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setHanding("confirm");
                }}
              >
                Use this device for {name}
              </button>
            ) : (
              <button
                type="button"
                className="button danger"
                disabled={handing === "pending"}
                onClick={() => void handOver()}
              >
                {handing === "pending" ? "Signing in…" : `Sign out and sign ${name} in`}
              </button>
            )}
            <button
              type="button"
              className="button secondary"
              disabled={handing === "pending"}
              onClick={onClose}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/**
 * One child's signed-in devices (06 §9.9): each with Sign out, and Sign out everywhere (confirmed).
 * Restricting is never gated, so neither asks for a code.
 */
export function ChildDevices({
  api,
  child,
  onChanged,
  onClose,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly child: Child;
  /** The devices changed: the household list's counts are refreshed. */
  readonly onChanged: () => void;
  readonly onClose: () => void;
  readonly onSessionLost: () => void;
}) {
  const [devices, setDevices] = useState<readonly ChildDevice[] | null>(null);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const name = child.displayName;

  /** Shows the devices as answered, after a load or a sign-out. */
  const show = useCallback(
    (result: Awaited<ReturnType<typeof listChildDevices>>) => {
      if (result.ok) setDevices(result.data.devices);
      else if (result.status === 401) onSessionLost();
      else setProblem(problemOf(result));
    },
    [onSessionLost],
  );

  useEffect(() => {
    void listChildDevices(api, child.id).then(show);
  }, [api, child.id, show]);

  async function signOut(device: ChildDevice | null) {
    if (pending) return;
    setPending(true);
    setProblem(null);
    setDone(null);
    const result =
      device === null
        ? await signOutChildDevices(api, child.id)
        : await signOutChildDevice(api, child.id, device.id);
    setPending(false);
    setConfirming(false);
    // Already signed out (another device, or it expired) is as good as done.
    if (result.ok || (device !== null && result.status === 404)) {
      setDone(
        device === null
          ? `Signed ${name} out everywhere.`
          : `Signed ${name} out of ${deviceLabel(device.userAgent)}.`,
      );
      onChanged();
      show(await listChildDevices(api, child.id));
    } else if (result.status === 401) onSessionLost();
    else setProblem(problemOf(result));
  }

  return (
    <Dialog title={`${name}'s devices`} variant="drawer" dismissible={!pending} onClose={onClose}>
      <p role="status" className={done === null ? "visually-hidden" : undefined}>
        {done}
      </p>
      {devices === null ? (
        problem === null ? (
          <p role="status">Loading…</p>
        ) : null
      ) : devices.length === 0 ? (
        <p>{name} isn&apos;t signed in on any device.</p>
      ) : (
        <ul className="plain stack">
          {devices.map((device) => (
            <li key={device.id} className="seat">
              <span>
                {deviceLabel(device.userAgent)}
                <br />
                <span className="hint">
                  Signed in {shortDate(device.createdAt)}, last seen {shortDate(device.lastSeenAt)}
                </span>
              </span>
              <button
                type="button"
                className="button secondary"
                disabled={pending}
                aria-label={`Sign ${name} out of ${deviceLabel(device.userAgent)}`}
                onClick={() => void signOut(device)}
              >
                Sign out
              </button>
            </li>
          ))}
        </ul>
      )}
      <Problem id={`devices-${child.id}-problem`} message={problem} />
      {confirming ? (
        <div className="stack" role="group" aria-labelledby={`devices-${child.id}-confirm`}>
          <p id={`devices-${child.id}-confirm`}>
            Sign {name} out on every device? You&apos;ll need a new code to sign {name} in again.
          </p>
          <div className="row">
            <button
              type="button"
              className="button danger"
              disabled={pending}
              onClick={() => void signOut(null)}
            >
              {pending ? "Signing out…" : "Sign out everywhere"}
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={pending}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          {devices !== null && devices.length > 0 ? (
            <button
              type="button"
              className="button secondary"
              disabled={pending}
              onClick={() => {
                setConfirming(true);
              }}
            >
              Sign out everywhere…
            </button>
          ) : null}
          <button type="button" className="button secondary" disabled={pending} onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </Dialog>
  );
}
