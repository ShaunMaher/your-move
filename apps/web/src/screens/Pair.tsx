/**
 * Sign in with a pairing code (07 §1, 06 §9.4; alpha A34): the child's own device signs in to its
 * profile with the code its adult made. A device with a session is told first whose session ends.
 * On success the client forgets everything about the previous person (06 §4), and the child sees
 * the notice of 06 §9.8 before its game list. The screen keeps nothing: not the code, not where the
 * visit came from.
 */
import type { ApiClient } from "@your-move/api-client";
import { type SyntheticEvent, useEffect, useRef, useState } from "react";

import type { Failure, Me } from "../auth-api.js";
import { childModeOf, childNotice } from "../child-mode.js";
import { pairThisDevice } from "../pairing.js";
import { Link, navigate } from "../router.js";
import { Page } from "./Page.js";
import { Problem } from "./Problem.js";

interface PairProps {
  readonly api: ApiClient;
  readonly appName: string;
  /** Who this device is signed in as now, if anyone. */
  readonly me: Me | null;
  /**
   * The device is now the child's: its account at once, or null when it couldn't be read back,
   * once the child has read the notice (Start playing), since the app then starts over.
   */
  readonly onPaired: (me: Me | null) => void;
}

/** A pairing code's characters once spaces and dashes are gone (06 §9.4). */
const PAIRING_CODE_LENGTH = 10;

/** What a refusal says: one text for every refused code, as the API has one answer (06 §9.4). */
function pairMessage(failure: Failure): string {
  switch (failure) {
    case "offline":
      return "You seem to be offline. Check your connection and try again.";
    case "rate-limited":
      return "Too many tries from your connection. Please wait a while and try again.";
    case "invalid-code":
    case "rejected":
      return "That code didn't work. Ask your grown-up for a new one.";
    default:
      return "Something went wrong. Please try again.";
  }
}

export function Pair({ api, appName, me, onPaired }: PairProps) {
  // A device with a session is asked first; a paired one shows the notice.
  const [step, setStep] = useState<"confirm" | "code" | "paired">(me === null ? "code" : "confirm");
  // Whom the notice names, once paired; null when the account couldn't be read back.
  const [child, setChild] = useState<Me | null>(null);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === "code") field.current?.focus();
  }, [step]);

  async function submit(event: SyntheticEvent) {
    event.preventDefault();
    if (pending) return;
    if (code.replace(/[\s-]/gu, "").length !== PAIRING_CODE_LENGTH) {
      setError(`Enter the ${String(PAIRING_CODE_LENGTH)}-character code your grown-up has.`);
      return;
    }
    setPending(true);
    setError(null);
    const outcome = await pairThisDevice(api, code);
    setPending(false);
    if (!outcome.ok) {
      setError(pairMessage(outcome.failure));
      return;
    }
    setCode("");
    setChild(outcome.data);
    setStep("paired");
    if (outcome.data !== null) onPaired(outcome.data);
  }

  if (step === "paired") {
    return (
      <Page appName={appName}>
        <h1 tabIndex={-1}>You&apos;re signed in</h1>
        <p>{childNotice(childModeOf(child)?.adultName ?? null)}</p>
        <button
          type="button"
          className="button"
          onClick={() => {
            if (child === null) onPaired(null);
            else navigate("/", { replace: true });
          }}
        >
          Start playing
        </button>
      </Page>
    );
  }

  if (step === "confirm" && me !== null) {
    return (
      <Page appName={appName} nav={<Link to="/">Home</Link>}>
        <h1 tabIndex={-1}>Sign in with a pairing code</h1>
        <p>
          This signs {me.displayName === null || me.displayName === "" ? "you" : me.displayName} out
          of this device. If your email is open on this device, sign out of it too: anyone who can
          read it could sign in as you.
        </p>
        <div className="row">
          <button
            type="button"
            className="button"
            onClick={() => {
              setStep("code");
            }}
          >
            Continue
          </button>
          <Link to="/" className="button secondary">
            Cancel
          </Link>
        </div>
      </Page>
    );
  }

  return (
    <Page appName={appName}>
      <h1 tabIndex={-1}>Sign in with a pairing code</h1>
      <form className="stack" onSubmit={(event) => void submit(event)} noValidate>
        <p>Type the code your grown-up gave you.</p>
        <div className="field">
          <label htmlFor="pairing-code">Pairing code</label>
          <input
            ref={field}
            id="pairing-code"
            name="pairing-code"
            className="code-input"
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            required
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
            }}
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null ? undefined : "pair-problem"}
          />
        </div>
        <Problem id="pair-problem" message={error} />
        <button type="submit" className="button" disabled={pending}>
          {pending ? "Checking…" : "Sign in"}
        </button>
      </form>
      <p className="aside">
        <Link to={me === null ? "/signin" : "/"}>{me === null ? "Back to sign in" : "Cancel"}</Link>
      </p>
    </Page>
  );
}
