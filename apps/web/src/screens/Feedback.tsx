/**
 * Send feedback (07 §1, 05 §Feedback; alpha A28): a problem report or an idea for the operator.
 * What goes with it is said above the Send button: the app version (the service worker's build
 * version, 07 §4), the screen it was opened from (a route pattern from the history entry's state,
 * never the URL) and the browser's user agent, which the server reads from the request.
 */
import type { ApiClient } from "@your-move/api-client";
import { type MouseEvent, type SyntheticEvent, useEffect, useRef, useState } from "react";

import { type Failure, sendFeedback } from "../auth-api.js";
import { buildVersion } from "../build-version.js";
import { readFeedbackEntry } from "../feedback-entry.js";
import { Link } from "../router.js";
import { Page } from "./Page.js";
import { Problem } from "./Problem.js";

/** As the server counts it (05 §Feedback): UTF-16 code units, which `maxLength` counts too. */
const MAX_LENGTH = 2000;

type Kind = "bug" | "idea";

const KINDS: readonly { readonly value: Kind; readonly label: string }[] = [
  { value: "bug", label: "Something's not working" },
  { value: "idea", label: "An idea" },
];

const PROBLEMS: Readonly<Record<Exclude<Failure, "unauthenticated">, string>> = {
  offline: "You seem to be offline. Check your connection and try again.",
  "rate-limited": "You've sent a lot of feedback recently. Please try again later.",
  rejected: "Your message couldn't be sent as it is. Remove any unusual characters and try again.",
  "invalid-code": "Something went wrong. Please try again.",
  failed: "Something went wrong. Please try again.",
};

const count = new Intl.NumberFormat("en");

interface FeedbackProps {
  readonly api: ApiClient;
  readonly appName: string;
  /** A call answered 401: the session ended elsewhere. */
  readonly onSessionLost: () => void;
}

export function Feedback({ api, appName, onSessionLost }: FeedbackProps) {
  // Read once: where this visit came from, if it came from a screen of the app.
  const [entry] = useState(() => readFeedbackEntry(window.history.state));
  const [kind, setKind] = useState<Kind | null>(entry?.bug === true ? "bug" : null);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const version = useRef<Promise<string | undefined> | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    // Asked once, while the person writes; Send waits for it at most the second it is allowed.
    version.current = buildVersion();
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (sent) status.current?.focus();
  }, [sent]);

  async function send(event: SyntheticEvent) {
    event.preventDefault();
    if (pending) return;
    if (kind === null) {
      setError("Choose what it's about.");
      return;
    }
    if (text.trim() === "") {
      setError("Write something first.");
      return;
    }
    setPending(true);
    setError(null);
    const appVersion = await (version.current ?? Promise.resolve(undefined));
    const outcome = await sendFeedback(api, {
      kind,
      text,
      ...(entry === null ? {} : { screen: entry.from }),
      ...(appVersion === undefined ? {} : { appVersion }),
    });
    if (!live.current) return;
    setPending(false);
    if (outcome.ok) {
      setSent(true);
      return;
    }
    if (outcome.failure === "unauthenticated") {
      onSessionLost();
      return;
    }
    // What was written stays, so it can be sent again.
    setError(PROBLEMS[outcome.failure]);
  }

  function again() {
    setKind(entry?.bug === true ? "bug" : null);
    setText("");
    setError(null);
    setSent(false);
    heading.current?.focus();
  }

  // Back where the person came from, when the app brought them here; otherwise the game list.
  const back =
    entry === null ? (
      <Link to="/">Back to games</Link>
    ) : (
      <a
        href="/"
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          window.history.back();
        }}
      >
        Back
      </a>
    );

  return (
    <Page appName={appName} nav={back}>
      <h1 tabIndex={-1} ref={heading}>
        Send feedback
      </h1>
      {sent ? (
        <section className="card stack">
          <p role="status" tabIndex={-1} ref={status}>
            Thanks — sent.
          </p>
          <div className="row">
            <button type="button" className="button secondary" onClick={again}>
              Send more feedback
            </button>
          </div>
          <p>{back}</p>
        </section>
      ) : (
        <form className="stack" noValidate onSubmit={(event) => void send(event)}>
          <p>Tell the people who run {appName} about a problem, or an idea to make it better.</p>
          <fieldset className="card stack">
            <legend>
              <h2>What is it about?</h2>
            </legend>
            {KINDS.map(({ value, label }) => (
              <label key={value} className="check">
                <input
                  type="radio"
                  name="feedback-kind"
                  value={value}
                  checked={kind === value}
                  onChange={() => {
                    setKind(value);
                    setError(null);
                  }}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor="feedback-text">Your message</label>
            <textarea
              id="feedback-text"
              rows={6}
              maxLength={MAX_LENGTH}
              value={text}
              aria-describedby="feedback-count feedback-problem"
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            <p id="feedback-count" className="hint">
              {count.format(text.length)} of {count.format(MAX_LENGTH)} characters
            </p>
          </div>
          <p className="hint">
            We&apos;ll also send the app version, the screen you came from and your browser type.
          </p>
          <Problem id="feedback-problem" message={error} />
          <div className="row">
            <button type="submit" className="button" disabled={pending}>
              {pending ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      )}
    </Page>
  );
}
