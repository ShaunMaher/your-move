/**
 * The frame around every game (07 §1, 02 §3): the floating menu button and its menu (your games,
 * new game, rules, history, game info, report a problem, resign), the results of a finished game,
 * and the module's own board. There is no header bar: the page's top belongs to the board (07 §5,
 * the hand-hold rule). The board reaches the server only through the `submit` and `preview` it is
 * given.
 *
 * Who draws what: while a board is on screen it draws the scores and whose turn it is (and its own
 * live status), and the frame adds neither, so nothing is said twice. The frame's player list and
 * turn line stand in only while there is no board to do it (loading, unsupported). A finished game
 * is the frame's Results card: ranks and how it ended (and the scores, if no board is drawn); the
 * board's own final summary is the module's breakdown of the scores.
 */
import type { ApiClient } from "@your-move/api-client";
import type { BoardProps, GameClientModule } from "@your-move/sdk/client";
import { useEffect, useRef, useState } from "react";

import { useChildMode } from "../child-mode.js";
import { Dialog } from "../Dialog.js";
import { FEEDBACK_PATH, feedbackState, SCREEN } from "../feedback-entry.js";
import type { GameEnvelope, Player } from "../game-api.js";
import { DELETED_PLAYER, endReasonText, seatLabel } from "../game-text.js";
import { Link, navigate } from "../router.js";
import { ChildNotice } from "./ChildNotice.js";
import { History } from "./History.js";
import { Problem } from "./Problem.js";
import { SourceLink } from "./SourceLink.js";

type Panel = "menu" | "rules" | "history" | "resign" | null;

interface FrameProps {
  readonly api: ApiClient;
  readonly appName: string;
  readonly gameName: string;
  readonly game: GameEnvelope;
  readonly view: unknown;
  readonly client: GameClientModule | null | "loading";
  readonly submit: BoardProps<unknown, unknown, unknown>["submit"];
  readonly preview: BoardProps<unknown, unknown, unknown>["preview"];
  /** The game's public resources for the board (02 §3), once loaded; one object while unchanged. */
  readonly resources: BoardProps<unknown, unknown, unknown>["resources"];
  /** Resigns; resolves to what went wrong, or `null` when it worked. */
  readonly onResign: () => Promise<string | null>;
  /**
   * Opens the finished game's rematch, creating or accepting it (05); resolves to what went wrong,
   * or `null` once it is on its way to the rematch.
   */
  readonly onRematch: () => Promise<RematchFailure | null>;
  /**
   * The creator adds a link joiner to their players (05 `add-player`); resolves to what went
   * wrong, or `null` when it was answered.
   */
  readonly onAddPlayer: (userId: string) => Promise<string | null>;
  readonly onSessionLost: () => void;
  /** `SOURCE_URL`, when the operator has set it: a link in the menu (alpha A31). */
  readonly sourceUrl?: string | undefined;
  /** Why the screen may be out of date (offline, a failing server), or `null`. */
  readonly notice: string | null;
}

const OUT_TEXT: Readonly<Record<string, string>> = {
  resigned: "resigned",
  timed_out: "ran out of time",
  declined: "declined",
  cancelled: "cancelled",
};

/** Whose turn it is, for a game under way. */
function turnText(game: GameEnvelope): string {
  if (game.yourTurn) return "Your turn";
  const waiting = game.players
    .filter((player) => player.seat !== null && game.toAct.includes(player.seat))
    .map(seatLabel);
  if (waiting.length === 1) return `${waiting[0] ?? ""}'s turn`;
  return waiting.length === 0 ? "Waiting" : `Waiting for ${waiting.join(" and ")}`;
}

function PlayerChip({ player, acting }: { player: Player; acting: boolean }) {
  const note = player.outReason === undefined ? "" : OUT_TEXT[player.outReason];
  return (
    <li className="chip" aria-current={acting ? "true" : undefined}>
      <span>{seatLabel(player)}</span>
      {player.score === undefined ? null : <strong>{String(player.score)}</strong>}
      {note === undefined || note === "" ? null : <span className="hint">{note}</span>}
    </li>
  );
}

/** Why the rematch button didn't open the rematch: the API's code and the text for it. */
export interface RematchFailure {
  readonly code: string;
  readonly message: string;
}

/** "Bob", "Bob and Di", "Bob, Di and Ed". */
function namesText(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

type Addable = NonNullable<GameEnvelope["canAddPlayers"]>[number];

/**
 * "Add <name> to your players?" for each link joiner the creator may add (07 §1, 02 §4, alpha
 * A19), with Add and Not now. An answered Add says the same whatever the server did with it: a
 * block makes the answer a silent `204` (06 §6.9).
 */
function AddPlayers({
  asked,
  onAdd,
  onNotNow,
}: {
  readonly asked: readonly Addable[];
  readonly onAdd: (person: Addable) => Promise<string | null>;
  readonly onNotNow: (person: Addable) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  async function add(person: Addable) {
    if (pending !== null) return;
    setPending(person.userId);
    setProblem(null);
    const failure = await onAdd(person);
    setPending(null);
    setProblem(failure);
  }
  return (
    <>
      {asked.length === 0 ? null : (
        <div className="stack">
          {asked.map((person) => (
            <div
              key={person.userId}
              role="group"
              aria-labelledby={`add-${person.userId}`}
              className="stack"
            >
              <p id={`add-${person.userId}`}>Add {person.displayName} to your players?</p>
              <p className="hint">
                They joined through your link. Once added, either of you can start a game with the
                other, a rematch included.
              </p>
              <div className="row">
                <button
                  type="button"
                  className="button"
                  disabled={pending !== null}
                  aria-label={
                    pending === person.userId
                      ? `Adding ${person.displayName}…`
                      : `Add ${person.displayName}`
                  }
                  aria-describedby="add-player-problem"
                  onClick={() => void add(person)}
                >
                  {pending === person.userId ? "Adding…" : "Add"}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={pending !== null}
                  aria-label={`Not now about ${person.displayName}`}
                  onClick={() => {
                    setProblem(null);
                    onNotNow(person);
                  }}
                >
                  Not now
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Problem id="add-player-problem" message={problem} />
    </>
  );
}

/** The rematch button's label, and what it says while busy, for your place in it (07 §1). */
interface RematchLabel {
  readonly idle: string;
  readonly busy: string;
}

/** The rematch button for your place in it (07 §1), or null when there's none to press. */
function rematchLabel(rematch: GameEnvelope["rematch"]): RematchLabel | null {
  if (rematch === undefined) return null;
  if (rematch === null) return { idle: "Rematch", busy: "Starting rematch…" };
  if (rematch.you === "invited") return { idle: "Accept rematch", busy: "Joining rematch…" };
  return rematch.you === "joined" ? { idle: "Go to rematch", busy: "Opening rematch…" } : null;
}

/**
 * A finished game's rematch button (07 §1, alpha A15): Rematch, Accept rematch or Go to rematch,
 * from the envelope's `rematch`, or none (`label` null); a refusal is shown under it, and stays
 * when the refetch after it takes the button away.
 */
function RematchButton({
  label,
  onRematch,
  needs,
}: {
  readonly label: RematchLabel | null;
  readonly onRematch: () => Promise<string | null>;
  /** What a rematch needs first (07 §1, alpha A19), said under the button; null for nothing. */
  readonly needs: string | null;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function press() {
    if (pending) return;
    setPending(true);
    setProblem(null);
    const failure = await onRematch();
    // On success the screen moves on to the rematch; the button stays busy until it does.
    if (failure !== null) {
      setPending(false);
      setProblem(failure);
    }
  }
  return (
    <>
      {label === null ? null : (
        <button
          type="button"
          className="button"
          disabled={pending}
          aria-describedby={needs === null ? "rematch-problem" : "rematch-needs rematch-problem"}
          onClick={() => void press()}
        >
          {pending ? label.busy : label.idle}
        </button>
      )}
      {label === null || needs === null ? null : (
        <p id="rematch-needs" className="hint">
          {needs}
        </p>
      )}
      <Problem id="rematch-problem" message={problem} />
    </>
  );
}

/**
 * The finished game's result: ranks when there are any, and how it ended. Scores are the board's
 * (its final summary has every player's), so they appear here only when no board is drawn.
 */
function Results({
  game,
  showScores,
  onRematch,
  onAddPlayer,
}: {
  readonly game: GameEnvelope;
  readonly showScores: boolean;
  readonly onRematch: () => Promise<RematchFailure | null>;
  readonly onAddPlayer: (userId: string) => Promise<string | null>;
}) {
  /** Who was added on this screen, by id, with the name shown for them. */
  const [added, setAdded] = useState<ReadonlyMap<string, string>>(new Map());
  /** Whose question Not now hid on this screen. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const listed = game.canAddPlayers ?? [];
  // Still to add: a Rematch refused for want of them asks again.
  const needed = listed.filter((person) => !added.has(person.userId));
  // Still asked: the line under Rematch names only these, so Not now silences it (A19-P-1).
  const asked = needed.filter((person) => !hidden.has(person.userId));
  const creator = game.players.find((player) => player.isCreator);
  const youCreated = creator?.isYou === true;
  // A child's rematch comes with its game creation in A36 (07 §1 Child mode).
  const child = useChildMode() !== null;
  async function add(person: Addable): Promise<string | null> {
    const failure = await onAddPlayer(person.userId);
    if (failure === null) setAdded((now) => new Map(now).set(person.userId, person.displayName));
    return failure;
  }
  async function rematchOrAsk(): Promise<string | null> {
    const failure = await onRematch();
    if (failure === null) return null;
    if (failure.code !== "INVALID_INVITEES") return failure.message;
    if (!youCreated) {
      // Perhaps they joined by link and weren't added: only the creator can add them (06 §6.11).
      // A creator whose account was deleted has no name to ask by (A19-P2-1).
      const name = creator?.userId == null ? null : creator.displayName;
      const who = name === null || name === DELETED_PLAYER ? "the game's creator" : name;
      return `You can't start this rematch yet. Ask ${who} to start it, or to add you to their players.`;
    }
    if (needed.length === 0) return failure.message;
    setHidden(new Set());
    return "Add them to your players first, then press Rematch again.";
  }
  const seated = game.players
    .filter((player) => player.seat !== null)
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || (a.seat ?? 0) - (b.seat ?? 0));
  const ranked = seated.some((player) => player.rank !== undefined);
  const title =
    game.status === "finished"
      ? "Final result"
      : game.status === "declined"
        ? "Declined, no result"
        : game.status === "cancelled"
          ? "Cancelled"
          : "Expired";
  const reason = game.status === "finished" ? endReasonText(game.endReason, game.status) : "";
  const rematch = game.status === "finished" ? rematchLabel(game.rematch) : null;
  return (
    <section className="card stack" aria-labelledby="results-heading">
      <h2 id="results-heading">{title}</h2>
      <ChildNotice />
      {reason === "" ? null : <p>{reason}</p>}
      {ranked ? (
        <ol className="results">
          {seated.map((player) => (
            <li key={player.seat}>
              <span className="rank">{player.rank === undefined ? "–" : String(player.rank)}</span>
              <span className="grow">{seatLabel(player)}</span>
              {showScores && player.score !== undefined ? (
                <strong>{String(player.score)}</strong>
              ) : null}
              {player.outReason === "resigned" ? <span className="hint">resigned</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {/* Only while there is someone to ask about: it brings a live region of its own. */}
      {game.status === "finished" && listed.length > 0 ? (
        <AddPlayers
          asked={asked}
          onAdd={add}
          onNotNow={(person) => {
            setHidden((now) => new Set(now).add(person.userId));
          }}
        />
      ) : null}
      {/* Mounted for the creator from the start, so each confirmation is announced (A19-P-4). */}
      {game.status === "finished" && game.canAddPlayers !== undefined ? (
        <div role="status">
          {[...added.values()].map((name) => (
            <p key={name}>Added {name} to your players.</p>
          ))}
        </div>
      ) : null}
      {game.status === "finished" && game.rematch !== undefined && !child ? (
        <RematchButton
          label={rematch}
          onRematch={rematchOrAsk}
          needs={
            game.rematch === null && asked.length > 0
              ? `To rematch, first add ${namesText(asked.map((person) => person.displayName))} to your players.`
              : null
          }
        />
      ) : null}
      <Link to="/" className={rematch === null || child ? "button" : "button secondary"}>
        Back to games
      </Link>
    </section>
  );
}

export function Frame(props: FrameProps) {
  const { api, game, view, client, gameName, notice, sourceUrl } = props;
  const [panel, setPanel] = useState<Panel>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const returnToMenu = useRef(false);
  const over = game.status !== "active";
  const canResign = game.status === "active" && game.yourSeat !== null && game.available;
  const seated = game.players.filter((player) => player.seat !== null);
  // A child has no Report a problem (07 §1 Child mode) and starts no games until A36.
  const child = useChildMode() !== null;

  function close() {
    setPanel(null);
    setProblem(null);
    // The opener (a menu item) is gone by now; the menu button is where focus belongs, once the
    // page is no longer inert (the effect below runs after the dialog has put it back).
    returnToMenu.current = true;
  }

  useEffect(() => {
    if (panel !== null || !returnToMenu.current) return;
    returnToMenu.current = false;
    menuButton.current?.focus();
  }, [panel]);

  async function resign() {
    if (pending) return;
    setPending(true);
    setProblem(null);
    const failure = await props.onResign();
    setPending(false);
    if (failure === null) close();
    else setProblem(failure);
  }

  let board;
  let drawn = false;
  if (!game.available) board = <p className="card">This game is no longer available.</p>;
  else if (client === "loading") board = <p role="status">Loading the board…</p>;
  else if (client === null) {
    board = (
      <p role="alert" className="problem">
        This game can&apos;t be shown by this version of the app. Reload the page to update.
      </p>
    );
  } else if (!client.versions.includes(game.gameVersion)) {
    board = (
      <p role="alert" className="problem">
        This game uses a version of the rules this app doesn&apos;t know. Reload the page to update.
      </p>
    );
  } else if (view === null || view === undefined) {
    board = over ? null : <p role="status">Loading the board…</p>;
  } else {
    board = (
      <client.Board
        game={game}
        view={view}
        submit={props.submit}
        preview={props.preview}
        {...(props.resources === undefined ? {} : { resources: props.resources })}
      />
    );
    drawn = true;
  }

  return (
    <div className="shell frame">
      <button
        ref={menuButton}
        type="button"
        className="frame-menu"
        aria-label="Menu"
        aria-haspopup="dialog"
        onClick={() => {
          setPanel("menu");
        }}
      >
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      <main className="stack frame-main">
        <h1 tabIndex={-1} className="visually-hidden">
          {gameName} game
        </h1>
        {notice === null ? null : (
          <p role="status" className="turn">
            {notice}
          </p>
        )}
        {over ? (
          <Results
            game={game}
            showScores={!drawn}
            onRematch={props.onRematch}
            onAddPlayer={props.onAddPlayer}
          />
        ) : null}
        {over || drawn ? null : (
          <>
            <ul className="chips" aria-label="Players">
              {seated.map((player) => (
                <PlayerChip
                  key={player.seat}
                  player={player}
                  acting={player.seat !== null && game.toAct.includes(player.seat)}
                />
              ))}
            </ul>
            <p className="turn" data-yours={game.yourTurn}>
              {turnText(game)}
            </p>
          </>
        )}
        <div className="frame-board">{board}</div>
      </main>

      {panel === "menu" ? (
        <Dialog title="Menu" onClose={close}>
          <nav aria-label="Go to" className="stack">
            <Link to="/" className="button secondary">
              Your games
            </Link>
            {child ? null : (
              <Link to="/new" className="button secondary">
                New game
              </Link>
            )}
          </nav>
          <ChildNotice />
          <dl className="details">
            <dt>Game</dt>
            <dd>{gameName}</dd>
            {game.resources.length === 0 ? null : (
              <>
                <dt>Word list</dt>
                <dd>{game.resources.map((resource) => resource.name).join(", ")}</dd>
              </>
            )}
            <dt>Players</dt>
            <dd>{seated.map(seatLabel).join(", ")}</dd>
          </dl>
          <div className="stack">
            <button
              type="button"
              className="button secondary"
              disabled={client === null || client === "loading"}
              onClick={() => {
                setPanel("rules");
              }}
            >
              Rules
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={client === null || client === "loading"}
              onClick={() => {
                setPanel("history");
              }}
            >
              History
            </button>
            {child ? null : (
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  // Where problems are noticed: "Something's not working" chosen already (07 §1).
                  navigate(FEEDBACK_PATH, { state: feedbackState(SCREEN.game, true) });
                }}
              >
                Report a problem
              </button>
            )}
            {sourceUrl === undefined ? null : (
              <SourceLink url={sourceUrl} className="button secondary" />
            )}
            {canResign ? (
              <button
                type="button"
                className="button danger"
                onClick={() => {
                  setPanel("resign");
                }}
              >
                Resign…
              </button>
            ) : null}
            <button type="button" className="button secondary" onClick={close}>
              Close
            </button>
          </div>
        </Dialog>
      ) : null}

      {panel === "rules" && client !== null && client !== "loading" ? (
        <Dialog title="Rules" onClose={close} variant="drawer">
          <client.RulesSheet options={game.options} gameVersion={game.gameVersion} />
          <button type="button" className="button secondary" onClick={close}>
            Close
          </button>
        </Dialog>
      ) : null}

      {panel === "history" && client !== null && client !== "loading" ? (
        <History
          api={api}
          game={game}
          client={client}
          onClose={close}
          onSessionLost={props.onSessionLost}
        />
      ) : null}

      {panel === "resign" ? (
        <Dialog title="Resign this game?" onClose={close} dismissible={!pending}>
          <p>Resigning ends the game for you and counts as a loss.</p>
          <Problem id="resign-problem" message={problem} />
          <div className="row">
            <button
              type="button"
              className="button danger"
              disabled={pending}
              onClick={() => void resign()}
            >
              {pending ? "Resigning…" : "Resign"}
            </button>
            <button type="button" className="button secondary" disabled={pending} onClick={close}>
              Keep playing
            </button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
