/**
 * Settings › Household (07 §1, 06 §9.2, §9.3, §9.9; alpha A33): an adult's child profiles. With
 * child profiles offered: the adult-age confirmation when it isn't current, the consent screen
 * first for any child whose consent was given to older wording, **Add a child** (the name with its
 * warning, the consent, then the emailed code), and per child its name, **Notifications on
 * <name>'s devices**, Rename and **Delete <name>'s profile**. With them turned off, the reduced
 * Household of an adult who still manages child profiles (06 §9.1): the list and the delete.
 *
 * An **adult** action answered `403 STEP_UP_REQUIRED` asks for the emailed code of its purpose and
 * sends the action again with it; inside the 10-minute window the server asks for nothing.
 * Controls sit below what they are about, and the sheets rise from the bottom edge (07 §5). Every
 * string the legal review owns comes from `household-consent.ts` (LEGAL: pending).
 */
import type { ApiClient } from "@your-move/api-client";
import { type SyntheticEvent, useCallback, useEffect, useId, useRef, useState } from "react";

import type { Me } from "../auth-api.js";
import { Dialog } from "../Dialog.js";
import type { Call } from "../game-api.js";
import {
  type Child,
  confirmAdult,
  createChild,
  deleteChild,
  listChildren,
  requestStepUpCode,
  type StepUpPurpose,
  updateChild,
} from "../household-api.js";
import {
  adultConfirmationLabel,
  CONSENT_CONFIRMATION,
  consentParts,
} from "../household-consent.js";
import { Link } from "../router.js";
import { cleanCode, CODE_LENGTH } from "../text.js";
import { Page } from "./Page.js";
import { Problem } from "./Problem.js";

interface HouseholdProps {
  readonly api: ApiClient;
  readonly appName: string;
  readonly operatorContact: string;
  /** `childProfiles.adultAge` of the config, or null while child profiles are off (reduced). */
  readonly adultAge: number | null;
  readonly me: Me;
  readonly onMeChanged: (me: Me) => void;
  /** A call answered 401: the session ended elsewhere. */
  readonly onSessionLost: () => void;
}

const OFFLINE = "You seem to be offline. Check your connection and try again.";
const SOMETHING_WRONG = "Something went wrong. Please try again.";

/** The warning under a child's name field (06 §9.3). */
const NAME_WARNING =
  "Other people in your household and in households you let your child play with will see this name. Don't use your child's full name.";

/** The code field's warning (06 §9.2, 07 §1). */
const CODE_WARNING =
  "This code also lets this device make other changes to your household for 10 minutes. Never read it out or send it to anyone.";

/** What a refused name says (06 §9.3: the display-name rules). */
const BAD_NAME =
  'That name can\'t be used. Pick another: no links, long numbers or words like "admin".';

/**
 * What a failed household call says, for the codes every action can meet. A `400 BAD_REQUEST`
 * means a refused name only for a call that sends one (`badRequest`); for any other it is just a
 * failure.
 */
function problemOf(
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
    default:
      return SOMETHING_WRONG;
  }
}

/** The emailed code, typed: the field, its warning and a way to send a new one. */
function CodeField({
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

/** The consent screen's text (06 §9.2) and its confirmation, never pre-ticked. */
function ConsentText({
  appName,
  operatorContact,
  agreed,
  onAgreed,
}: {
  readonly appName: string;
  readonly operatorContact: string;
  readonly agreed: boolean;
  readonly onAgreed: (agreed: boolean) => void;
}) {
  return (
    <div className="stack">
      {consentParts(appName, operatorContact).map((part) => (
        <div key={part.heading}>
          <h3>{part.heading}</h3>
          <p>{part.text}</p>
        </div>
      ))}
      <label className="check">
        <input
          type="checkbox"
          name="consent"
          checked={agreed}
          onChange={(event) => {
            onAgreed(event.target.checked);
          }}
        />
        <span className="check-text">{CONSENT_CONFIRMATION}</span>
      </label>
    </div>
  );
}

/**
 * Runs an **adult** action: once without a code, and when the server asks for one, emails a code
 * of `purpose` and waits for it (`step` becomes "code"); `submit(code)` sends it again with it.
 */
function useAdultAction<T>(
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

/** Add a child (06 §9.3): the name, then the consent, then the emailed code if asked for. */
function AddChild({
  api,
  appName,
  operatorContact,
  email,
  onAdded,
  onClose,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly appName: string;
  readonly operatorContact: string;
  readonly email: string | null;
  readonly onAdded: (name: string) => void;
  readonly onClose: () => void;
  readonly onSessionLost: () => void;
}) {
  const [name, setName] = useState("");
  const [named, setNamed] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const action = useAdultAction(
    api,
    "child_create",
    (code) => createChild(api, name, code),
    (created) => {
      onAdded(created.displayName);
    },
    onSessionLost,
    BAD_NAME,
  );
  const problemId = useId();
  // A refused name goes back to the name step, the code (if any) still good for the window.
  const refusedName = action.refused === "BAD_REQUEST";

  function next(event: SyntheticEvent) {
    event.preventDefault();
    if (name.trim() === "") {
      action.setProblem("Enter a name for your child.");
      return;
    }
    action.setProblem(null);
    action.clearRefused();
    setNamed(true);
  }

  function add(event: SyntheticEvent) {
    event.preventDefault();
    void action.submit();
  }

  const naming = !named || refusedName;
  return (
    <Dialog title="Add a child" variant="drawer" dismissible={!action.pending} onClose={onClose}>
      {naming ? (
        <form className="stack" onSubmit={next} noValidate>
          <div className="field">
            <label htmlFor="child-name">Your child&apos;s name</label>
            <p id="child-name-hint" className="hint">
              {NAME_WARNING}
            </p>
            <input
              id="child-name"
              name="displayName"
              type="text"
              autoComplete="off"
              required
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (refusedName) {
                  setNamed(false);
                  action.clearRefused();
                }
              }}
              aria-describedby={`child-name-hint ${problemId}`}
            />
          </div>
          <Problem id={problemId} message={action.problem} />
          <div className="row">
            <button type="submit" className="button">
              Continue
            </button>
            <button type="button" className="button secondary" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <form className="stack" onSubmit={add} noValidate>
          {action.step === "code" ? (
            <CodeField
              email={email}
              code={action.code}
              onCode={action.setCode}
              onResend={() => void action.resend()}
              pending={action.pending}
              problemId={problemId}
            />
          ) : (
            <ConsentText
              appName={appName}
              operatorContact={operatorContact}
              agreed={agreed}
              onAgreed={setAgreed}
            />
          )}
          <Problem id={problemId} message={action.problem} />
          <div className="row">
            <button
              type="submit"
              className="button"
              disabled={action.pending || !agreed || (action.step === "code" && action.code === "")}
            >
              {action.pending ? "Adding…" : `Add ${name.trim()}`}
            </button>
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
      )}
    </Dialog>
  );
}

/**
 * The consent screen for a child whose consent was given to older wording (06 §9.2): an **adult**
 * action, with the `household` code.
 */
function RenewConsent({
  api,
  appName,
  operatorContact,
  email,
  child,
  onRenewed,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly appName: string;
  readonly operatorContact: string;
  readonly email: string | null;
  readonly child: Child;
  readonly onRenewed: (child: Child) => void;
  readonly onSessionLost: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const action = useAdultAction(
    api,
    "household",
    (code) =>
      updateChild(api, child.id, {
        consent: true,
        ...(code === undefined ? {} : { stepUpCode: code }),
      }),
    onRenewed,
    onSessionLost,
  );
  const id = useId();
  return (
    <section className="card stack" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Your consent for {child.displayName}</h2>
      <p>The wording has changed since you gave it. Please read it and agree again.</p>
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
            problemId={`${id}-problem`}
          />
        ) : (
          <ConsentText
            appName={appName}
            operatorContact={operatorContact}
            agreed={agreed}
            onAgreed={setAgreed}
          />
        )}
        <Problem id={`${id}-problem`} message={action.problem} />
        <button
          type="submit"
          className="button"
          disabled={action.pending || !agreed || (action.step === "code" && action.code === "")}
        >
          {action.pending ? "Saving…" : "Give consent"}
        </button>
      </form>
    </section>
  );
}

/** The adult-age confirmation (06 §9.2), when it isn't current. */
function ConfirmAdult({
  api,
  adultAge,
  onMeChanged,
  onSessionLost,
}: Pick<HouseholdProps, "api" | "onMeChanged" | "onSessionLost"> & { readonly adultAge: number }) {
  const [checked, setChecked] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function confirm(event: SyntheticEvent) {
    event.preventDefault();
    if (pending || !checked) return;
    setPending(true);
    setProblem(null);
    const result = await confirmAdult(api);
    setPending(false);
    if (result.ok) onMeChanged(result.data);
    else if (result.status === 401) onSessionLost();
    else setProblem(problemOf(result));
  }

  return (
    <section className="card stack" aria-labelledby="adult-heading">
      <h2 id="adult-heading">Before you add a child</h2>
      <form className="stack" onSubmit={(event) => void confirm(event)} noValidate>
        <label className="check">
          <input
            type="checkbox"
            name="adultAttested"
            checked={checked}
            onChange={(event) => {
              setChecked(event.target.checked);
            }}
            aria-describedby="adult-problem"
          />
          <span className="check-text">{adultConfirmationLabel(adultAge)}</span>
        </label>
        <Problem id="adult-problem" message={problem} />
        <button type="submit" className="button" disabled={pending || !checked}>
          {pending ? "Saving…" : "Confirm"}
        </button>
      </form>
    </section>
  );
}

/** Rename one child (06 §9.3): counted toward the child-name budget. */
function RenameChild({
  api,
  child,
  onRenamed,
  onClose,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly child: Child;
  readonly onRenamed: (child: Child) => void;
  readonly onClose: () => void;
  readonly onSessionLost: () => void;
}) {
  const [name, setName] = useState(child.displayName);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save(event: SyntheticEvent) {
    event.preventDefault();
    if (pending) return;
    if (name.trim() === "") {
      setProblem("Enter a name for your child.");
      return;
    }
    setPending(true);
    setProblem(null);
    const result = await updateChild(api, child.id, { displayName: name });
    setPending(false);
    if (result.ok) onRenamed(result.data);
    else if (result.status === 401) onSessionLost();
    else setProblem(problemOf(result, BAD_NAME));
  }

  return (
    <Dialog
      title={`Rename ${child.displayName}`}
      variant="drawer"
      dismissible={!pending}
      onClose={onClose}
    >
      <form className="stack" onSubmit={(event) => void save(event)} noValidate>
        <div className="field">
          <label htmlFor="rename-child">Name</label>
          <p id="rename-child-hint" className="hint">
            {NAME_WARNING}
          </p>
          <input
            id="rename-child"
            name="displayName"
            type="text"
            autoComplete="off"
            required
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
            aria-describedby="rename-child-hint rename-problem"
          />
        </div>
        <Problem id="rename-problem" message={problem} />
        <div className="row">
          <button type="submit" className="button" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </button>
          <button type="button" className="button secondary" disabled={pending} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Delete one child's profile (06 §9.3, §9.11): confirmed, with what goes and what stays. */
function DeleteChild({
  api,
  child,
  onDeleted,
  onClose,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly child: Child;
  readonly onDeleted: () => void;
  readonly onClose: () => void;
  readonly onSessionLost: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const name = child.displayName;

  async function remove() {
    if (pending) return;
    setPending(true);
    setProblem(null);
    const result = await deleteChild(api, child.id);
    setPending(false);
    // Already gone (another device) is as good as done.
    if (result.ok || result.status === 404) onDeleted();
    else if (result.status === 401) onSessionLost();
    else setProblem(problemOf(result));
  }

  return (
    <Dialog
      title={`Delete ${name}'s profile?`}
      variant="drawer"
      dismissible={!pending}
      onClose={onClose}
    >
      <p>
        This deletes {name}&apos;s profile with its devices, blocks and settings, and takes {name}{" "}
        out of every game. Games shared with others keep a &quot;Deleted player&quot; in {name}
        &apos;s place. This can&apos;t be undone.
      </p>
      <Problem id="delete-problem" message={problem} />
      <div className="row">
        <button
          type="button"
          className="button danger"
          disabled={pending}
          onClick={() => void remove()}
        >
          {pending ? "Deleting…" : `Delete ${name}'s profile`}
        </button>
        <button type="button" className="button secondary" disabled={pending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/** One child's notifications setting (06 §9.10): saved at once, shown as the server's answer. */
function ChildNotifications({
  api,
  child,
  onChanged,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly child: Child;
  readonly onChanged: (child: Child) => void;
  readonly onSessionLost: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = `notifications-${child.id}`;

  async function change(notifications: boolean) {
    if (pending) return;
    setPending(true);
    setProblem(null);
    const result = await updateChild(api, child.id, { settings: { notifications } });
    setPending(false);
    if (result.ok) onChanged(result.data);
    else if (result.status === 401) onSessionLost();
    else setProblem(result.status === 0 ? OFFLINE : "The setting wasn't saved. Please try again.");
  }

  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={child.settings.notifications}
          disabled={pending}
          aria-describedby={`${id}-problem`}
          onChange={(event) => void change(event.target.checked)}
        />
        <span className="check-text">Notifications on {child.displayName}&apos;s devices</span>
      </label>
      <Problem id={`${id}-problem`} message={problem} />
    </>
  );
}

type Sheet =
  | { readonly kind: "add" }
  | { readonly kind: "rename"; readonly child: Child }
  | { readonly kind: "delete"; readonly child: Child };

export function Household({
  api,
  appName,
  operatorContact,
  adultAge,
  me,
  onMeChanged,
  onSessionLost,
}: HouseholdProps) {
  const reduced = adultAge === null;
  const [children, setChildren] = useState<readonly Child[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  /** What the last change did, announced. */
  const [done, setDone] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Shows the list as answered, after a load or a change. */
  const show = useCallback(
    (result: Awaited<ReturnType<typeof listChildren>>) => {
      if (!mounted.current) return;
      if (result.ok) {
        setChildren(result.data.children);
        setProblem(null);
      } else if (result.status === 401) onSessionLost();
      else setProblem("Couldn't load your household. Try again later.");
    },
    [onSessionLost],
  );

  useEffect(() => {
    void listChildren(api).then(show);
  }, [api, show]);

  /** One child as the server now answers it. */
  const replace = (child: Child) => {
    setChildren((now) => now?.map((other) => (other.id === child.id ? child : other)) ?? null);
  };

  /** A change took the focused control away: focus the heading and announce what happened. */
  const announce = (message: string) => {
    setSheet(null);
    setDone(message);
    void listChildren(api).then(show);
    heading.current?.focus();
  };

  const adultConfirmed = !reduced && me.adultAttested === true;
  const renewing = adultConfirmed ? children?.find((child) => child.consentRequired) : undefined;

  return (
    <Page appName={appName} nav={<Link to="/settings">Settings</Link>}>
      <h1 ref={heading} tabIndex={-1}>
        Household
      </h1>
      <p role="status" className={done === null ? "visually-hidden" : undefined}>
        {done}
      </p>
      {reduced ? <p>Child profiles are turned off on this site.</p> : null}
      {adultAge !== null && !adultConfirmed ? (
        <ConfirmAdult
          api={api}
          adultAge={adultAge}
          onMeChanged={onMeChanged}
          onSessionLost={onSessionLost}
        />
      ) : null}
      {renewing === undefined ? null : (
        <RenewConsent
          key={renewing.id}
          api={api}
          appName={appName}
          operatorContact={operatorContact}
          email={me.email ?? null}
          child={renewing}
          onRenewed={(child) => {
            // The consent screen goes with the focus in it: the heading takes it.
            replace(child);
            setDone(`Consent saved for ${child.displayName}.`);
            heading.current?.focus();
          }}
          onSessionLost={onSessionLost}
        />
      )}
      <section className="card stack" aria-labelledby="children-heading">
        <h2 id="children-heading">Your children</h2>
        {children === null ? (
          problem === null ? (
            <p role="status">Loading…</p>
          ) : null
        ) : children.length === 0 ? (
          <p>You haven&apos;t added a child profile yet.</p>
        ) : (
          <ul className="plain stack">
            {children.map((child) => (
              <li key={child.id} className="stack">
                <h3>{child.displayName}</h3>
                {reduced ? null : (
                  <ChildNotifications
                    api={api}
                    child={child}
                    onChanged={replace}
                    onSessionLost={onSessionLost}
                  />
                )}
                <div className="row">
                  {reduced ? null : (
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => {
                        setSheet({ kind: "rename", child });
                      }}
                    >
                      Rename
                    </button>
                  )}
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setSheet({ kind: "delete", child });
                    }}
                  >
                    Delete {child.displayName}&apos;s profile
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Problem id="children-problem" message={problem} />
      </section>
      {adultConfirmed && renewing === undefined ? (
        // The consent screen comes first while any child needs it (07 §1).
        <button
          type="button"
          className="button"
          onClick={() => {
            setDone(null);
            setSheet({ kind: "add" });
          }}
        >
          Add a child
        </button>
      ) : null}
      {sheet?.kind === "add" ? (
        <AddChild
          api={api}
          appName={appName}
          operatorContact={operatorContact}
          email={me.email ?? null}
          onAdded={(name) => {
            announce(`Added ${name}.`);
          }}
          onClose={() => {
            setSheet(null);
          }}
          onSessionLost={onSessionLost}
        />
      ) : null}
      {sheet?.kind === "rename" ? (
        <RenameChild
          api={api}
          child={sheet.child}
          onRenamed={(child) => {
            replace(child);
            setSheet(null);
            setDone(`Renamed to ${child.displayName}.`);
          }}
          onClose={() => {
            setSheet(null);
          }}
          onSessionLost={onSessionLost}
        />
      ) : null}
      {sheet?.kind === "delete" ? (
        <DeleteChild
          api={api}
          child={sheet.child}
          onDeleted={() => {
            announce(`Deleted ${sheet.child.displayName}'s profile.`);
          }}
          onClose={() => {
            setSheet(null);
          }}
          onSessionLost={onSessionLost}
        />
      ) : null}
    </Page>
  );
}
