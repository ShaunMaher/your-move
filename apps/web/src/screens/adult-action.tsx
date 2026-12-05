/**
 * The parts every **adult** household action shares (06 §9.2, 07 §1 Step-up; alpha A33, A34): what
 * a refused household call says, the emailed code's field with its warning, and the hook that runs
 * an action once without a code and, when the server asks, emails the code of its purpose and sends
 * the action again with it.
 */
import type { ApiClient } from "@your-move/api-client";
import { useId, useState } from "react";

import type { Call } from "../game-api.js";
import { requestStepUpCode, type StepUpPurpose } from "../household-api.js";
import { cleanCode, CODE_LENGTH } from "../text.js";

export const OFFLINE = "You seem to be offline. Check your connection and try again.";
export const SOMETHING_WRONG = "Something went wrong. Please try again.";

/** The code field's warning (06 §9.2, 07 §1). */
const CODE_WARNING =
  "This code also lets this device make other changes to your household for 10 minutes. Never read it out or send it to anyone.";

/**
 * What a failed household call says, for the codes every action can meet. A `400 BAD_REQUEST`
 * means a refused name only for a call that sends one (`badRequest`); for any other it is just a
 * failure.
 */
export function problemOf(
  result: Extract<Call<unknown>, { ok: false }>,
  badRequest: string = SOMETHING_WRONG,
): string {
  if (result.status === 0) return OFFLINE;
  switch (result.code) {
    case "BAD_REQUEST":
      return badRequest;
    case "INVALID_CODE":
      return "That code is wrong or has expired. Check the newest email, or send a new code.";
    case "RATE_LIMITED":
      return "That's a lot of changes for now. Please try again later.";
    case "TOO_MANY_CHILDREN":
      return "You already have as many child profiles as you can add.";
    case "ONBOARDING_REQUIRED":
    case "ADULT_CONFIRMATION_REQUIRED":
      return "Confirm your age first, then try again.";
    case "NOT_FOUND":
      return "That profile isn't in your household any more.";
    case "CONSENT_REQUIRED":
      return "Give your consent for this profile again first.";
    default:
      return SOMETHING_WRONG;
  }
}

/** The emailed code, typed: the field, its warning and a way to send a new one. */
export function CodeField({
  email,
  code,
  onCode,
  onResend,
  pending,
  problemId,
}: {
  readonly email: string | null;
  readonly code: string;
  readonly onCode: (code: string) => void;
  readonly onResend: () => void;
  readonly pending: boolean;
  /** The form's problem line, which also describes the field. */
  readonly problemId: string;
}) {
  // Ids of this instance: two forms with a code field may be on the page at once.
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={`${id}-code`}>Code from your email</label>
      <p id={`${id}-hint`} className="hint">
        {email === null ? "We've emailed you a code." : `We've emailed a code to ${email}.`}{" "}
        {CODE_WARNING}
      </p>
      <input
        id={`${id}-code`}
        name="code"
        className="code-input"
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH + 2}
        required
        value={code}
        onChange={(event) => {
          onCode(cleanCode(event.target.value));
        }}
        aria-describedby={`${id}-hint ${problemId}`}
      />
      <button type="button" className="button secondary" disabled={pending} onClick={onResend}>
        Send a new code
      </button>
    </div>
  );
}

/**
 * Runs an **adult** action: once without a code, and when the server asks for one, emails a code
 * of `purpose` and waits for it (`step` becomes "code"); `submit(code)` sends it again with it.
 */
export function useAdultAction<T>(
  api: ApiClient,
  purpose: StepUpPurpose,
  attempt: (code: string | undefined) => Promise<Call<T>>,
  onDone: (data: T) => void,
  onSessionLost: () => void,
  /** What a `400 BAD_REQUEST` of the action itself says (a refused name, for one that sends it). */
  badRequest: string = SOMETHING_WRONG,
) {
  const [step, setStep] = useState<"start" | "code">("start");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The error code of the last refusal, for a flow that goes back a step on one. */
  const [refused, setRefused] = useState<string | null>(null);

  async function sendCode(): Promise<void> {
    const sent = await requestStepUpCode(api, purpose);
    if (sent.ok) {
      setStep("code");
      setCode("");
      return;
    }
    if (sent.status === 401) onSessionLost();
    else setProblem(problemOf(sent));
  }

  async function submit(): Promise<void> {
    if (pending) return;
    setPending(true);
    setProblem(null);
    setRefused(null);
    const result = await attempt(step === "code" ? code : undefined);
    if (result.ok) {
      setPending(false);
      setStep("start");
      setCode("");
      onDone(result.data);
      return;
    }
    if (result.status === 401) {
      onSessionLost();
      return;
    }
    if (result.code === "STEP_UP_REQUIRED") await sendCode();
    else {
      setRefused(result.code);
      setProblem(problemOf(result, badRequest));
    }
    setPending(false);
  }

  async function resend(): Promise<void> {
    if (pending) return;
    setPending(true);
    setProblem(null);
    await sendCode();
    setPending(false);
  }

  return {
    step,
    code,
    setCode,
    pending,
    problem,
    setProblem,
    refused,
    clearRefused: () => {
      setRefused(null);
    },
    submit,
    resend,
  };
}
