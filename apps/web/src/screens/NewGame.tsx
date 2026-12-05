/**
 * The new-game flow (07 §1.1): pick a game, set its options (the module's own form), choose the
 * players — people you've played, picked from the list, anyone by email, or a join link for the
 * seats left open — check them, create. The alpha's slice of the flow: no AI seats, seat order or
 * turn timeout (10, Alpha), so the creator's choices are the game, the options, the seat count,
 * the players and the link. A game whose seats are all people you've played starts at once and
 * opens on the board; otherwise the lobby, which shows a link made with the game once (alpha A18).
 *
 * Games with a child profile (07 §1, 06 §9.7, alpha A36): in a type that can seat a child, the
 * players step adds "Your household" from `GET /api/v1/players/household`; once a child is picked,
 * or when a child creates, the game has picked players only, every one an invitation, so the
 * address fields and the join link go, with the one-line reason. A child is offered only the
 * types that can seat a child, and its players step shows only the household list.
 */
import type { ApiClient } from "@your-move/api-client";
import type { GameClientModule } from "@your-move/sdk/client";
import { type SyntheticEvent, useEffect, useRef, useState } from "react";

import { loadCatalog } from "../catalog.js";
import { useChildMode } from "../child-mode.js";
import { createProblem } from "../create-problems.js";
import {
  type CatalogGame,
  createGame,
  type HouseholdPlayer,
  listHouseholdPlayers,
  listRecentPlayers,
  type RecentPlayer,
} from "../game-api.js";
import { GameIcon } from "../GameIcon.js";
import { loadGameClient } from "../games.js";
import { handOffJoinLink } from "../join-link-handoff.js";
import { rememberPushOffered, shouldOfferPush } from "../push.js";
import { PushOffer } from "../PushOffer.js";
import { navigate, Link } from "../router.js";
import { fitAddresses, lastPlayed, looksLikeEmail } from "../text.js";
import { Page } from "./Page.js";
import { Problem } from "./Problem.js";

interface NewGameProps {
  readonly api: ApiClient;
  readonly appName: string;
  /** The instance's VAPID public key, for the notifications offer after creating (03 §7). */
  readonly pushKey: string | undefined;
  readonly ownEmail: string;
  /** Whether the instance offers child profiles (`GET /api/v1/config`'s `childProfiles`). */
  readonly childProfiles?: boolean;
  /** The session is gone (401). */
  readonly onSessionLost: () => void;
}

type Step = "game" | "options" | "players" | "review";

function playerRange(game: CatalogGame): string {
  const { min, max } = game.players;
  return min === max ? `${String(min)} players` : `${String(min)} to ${String(max)} players`;
}

/** How a household entry reads: a child as "<name> (<adultName>'s)" (07 §1). */
function householdName(player: HouseholdPlayer): string {
  return player.adultName === undefined
    ? player.displayName
    : `${player.displayName} (${player.adultName}'s)`;
}

export function NewGame({
  api,
  appName,
  pushKey,
  ownEmail,
  childProfiles = false,
  onSessionLost,
}: NewGameProps) {
  const child = useChildMode() !== null;
  const [games, setGames] = useState<readonly CatalogGame[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step>("game");
  const [chosen, setChosen] = useState<CatalogGame | null>(null);
  const [client, setClient] = useState<GameClientModule | null | "loading">("loading");
  const [options, setOptions] = useState<unknown>({});
  const [seats, setSeats] = useState(2);
  const [emails, setEmails] = useState<readonly string[]>([""]);
  /** People you've played (05 `/players/recent`); null until loaded, or if they couldn't be. */
  const [recent, setRecent] = useState<readonly RecentPlayer[] | null>(null);
  /** Your household (05 `/players/household`), with child profiles on; null until loaded. */
  const [household, setHousehold] = useState<readonly HouseholdPlayer[] | null>(null);
  /** The past opponents picked, by user id, in the order picked: each fills a seat. */
  const [picked, setPicked] = useState<readonly string[]>([]);
  /** A join link for the seats left open (07 §1.1 step 3); address fields may then stay empty. */
  const [withLink, setWithLink] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** The created game's path, while the notifications offer is open. */
  const [offering, setOffering] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** The game whose client module is wanted now: a load for any other one is ignored when it ends. */
  const wanted = useRef<string | null>(null);
  useEffect(
    () => () => {
      wanted.current = null;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void loadCatalog(api).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setGames(result.data.games);
        setLoadError(null);
      } else if (result.status === 401) onSessionLost();
      else {
        setLoadError(
          result.status === 0
            ? "You seem to be offline. Check your connection and try again."
            : "Couldn't load the games. Please try again.",
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api, attempt, onSessionLost]);

  // The people you've played, for the players step. Without them, typing addresses still works.
  useEffect(() => {
    let cancelled = false;
    void listRecentPlayers(api).then((result) => {
      if (cancelled) return;
      if (result.ok) setRecent(result.data.players);
      else if (result.status === 401) onSessionLost();
    });
    return () => {
      cancelled = true;
    };
  }, [api, onSessionLost]);

  // The household's pickable people, for a game type that can seat a child.
  useEffect(() => {
    if (!childProfiles) return;
    let cancelled = false;
    void listHouseholdPlayers(api).then((result) => {
      if (cancelled) return;
      if (result.ok) setHousehold(result.data.players);
      else if (result.status === 401) onSessionLost();
    });
    return () => {
      cancelled = true;
    };
  }, [api, childProfiles, onSessionLost]);

  // A step is a new screen for a screen reader: start reading at its heading.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  function choose(game: CatalogGame) {
    setChosen(game);
    setOptions(game.defaults ?? {});
    const seatCount = game.players.min;
    setSeats(seatCount);
    setPicked([]);
    setEmails(Array.from({ length: seatCount - 1 }, () => ""));
    setProblem(null);
    setClient("loading");
    wanted.current = game.type;
    void loadGameClient(game.type).then((module) => {
      if (wanted.current === game.type) setClient(module);
    });
    setStep("options");
  }

  /** Keeps one address field for each seat that no picked past opponent fills. */
  function fitEmails(open: number) {
    setEmails((now) => fitAddresses(now, open));
  }

  function setSeatCount(next: number) {
    setSeats(next);
    const kept = picked.slice(0, next - 1);
    setPicked(kept);
    fitEmails(next - 1 - kept.length);
  }

  /** The household list, in a game type that can seat a child (02 §7.2). */
  const householdHere = chosen?.childProfiles === true ? (household ?? []) : [];
  const householdEntry = (userId: string) =>
    householdHere.find((player) => player.userId === userId);
  /** A game with a child: a child creates it, or a child is picked (06 §9.7). */
  const childGame = (list: readonly string[]) =>
    child || list.some((id) => householdEntry(id)?.adultName !== undefined);
  const withChild = childGame(picked);
  /**
   * How many people may be picked. A game with a child has picked players only, so its seats are
   * the picks and the creator, up to the type's most (06 §9.7 rule 2); otherwise the seat count's.
   */
  const pickCap = (list: readonly string[]) =>
    childGame(list) ? (chosen?.players.max ?? 2) - 1 : seats - 1;
  /** The seats the game is created with. */
  const gameSeats = withChild ? picked.length + 1 : seats;

  /** Picking someone fills a seat; unpicking frees it for an address. */
  function togglePicked(userId: string) {
    const added = [...picked, userId];
    const next = picked.includes(userId)
      ? picked.filter((id) => id !== userId)
      : added.slice(0, pickCap(added));
    setPicked(next);
    fitEmails(seats - 1 - next.length);
    setProblem(null);
  }

  const nameOf = (userId: string): string => {
    const own = householdEntry(userId);
    if (own !== undefined) return householdName(own);
    return recent?.find((player) => player.userId === userId)?.displayName ?? "";
  };

  /** A link is asked for only while a seat is left for it (picks may fill every seat). */
  const asksLink = !withChild && withLink && seats - 1 - picked.length > 0;
  /** The addresses to invite: every field, or with a link only the ones filled in; none with a child. */
  const invitedEmails = withChild ? [] : asksLink ? emails.filter((email) => email !== "") : emails;

  function checkPlayers(event: SyntheticEvent) {
    event.preventDefault();
    if (withChild) {
      // Picked players only (06 §9.7 rule 2).
      if (picked.length === 0 || gameSeats < (chosen?.players.min ?? 2)) {
        setProblem(
          picked.length === 0
            ? "Pick who you're playing."
            : `Pick at least ${String((chosen?.players.min ?? 2) - 1)} people for this game.`,
        );
        return;
      }
      setProblem(null);
      setStep("review");
      return;
    }
    const typed = emails.map((email) => email.trim().toLowerCase());
    const filled = asksLink ? typed.filter((email) => email !== "") : typed;
    if (filled.some((email) => !looksLikeEmail(email))) {
      setProblem(
        asksLink
          ? "Check the addresses, or leave a field empty for the join link to fill."
          : "Enter an email address for each player.",
      );
      return;
    }
    if (new Set(filled).size !== filled.length) {
      setProblem("Each address must be different.");
      return;
    }
    if (typed.includes(ownEmail.toLowerCase())) {
      setProblem("That's your own address. Enter the other person's.");
      return;
    }
    setEmails(typed);
    setProblem(null);
    setStep("review");
  }

  async function create() {
    if (chosen === null || pending) return;
    setPending(true);
    setProblem(null);
    const result = await createGame(api, {
      gameType: chosen.type,
      options,
      seats: gameSeats,
      invitees: [
        ...picked.map((userId) => ({ userId })),
        ...invitedEmails.map((email) => ({ email })),
      ],
      ...(asksLink ? { joinLink: true } : {}),
    });
    if (result.ok) {
      const path = `/g/${encodeURIComponent(result.data.game.id)}`;
      // Shown once, by the lobby: never stored, never in the address bar (06 §6.8).
      if (result.data.joinLinkUrl !== undefined) {
        handOffJoinLink(result.data.game.id, result.data.joinLinkUrl);
      }
      // A child's device is never offered notifications (06 §9.8).
      if (!child && pushKey !== undefined && (await shouldOfferPush(pushKey))) {
        rememberPushOffered();
        setOffering(path);
      } else navigate(path);
      return;
    }
    setPending(false);
    if (result.status === 401) onSessionLost();
    else if (withChild && result.code === "INVALID_INVITEES") {
      // Step 3 (06 §9.7): the picks themselves aren't allowed together in a game with a child.
      setProblem(
        "Some of the people you picked can't play together in a game with a child profile. Pick from your household.",
      );
    } else setProblem(createProblem(result.status, result.code));
  }

  /** The game types offered: for a child, only those that can seat a child (07 §1). */
  const offered = (all: readonly CatalogGame[]) =>
    child ? all.filter((game) => game.childProfiles === true) : all;

  /** One pickable person: a checkbox that fills a seat. */
  const pickBox = (userId: string, label: string, secondary: string | null) => {
    const isPicked = picked.includes(userId);
    return (
      <label key={userId} className="check">
        <input
          type="checkbox"
          checked={isPicked}
          disabled={!isPicked && picked.length >= pickCap([...picked, userId])}
          aria-describedby="picked-note"
          onChange={() => {
            togglePicked(userId);
          }}
        />
        <span className="check-text">
          {label}
          {secondary === null ? null : (
            <>
              <span className="visually-hidden">,</span> <span className="hint">{secondary}</span>
            </>
          )}
        </span>
      </label>
    );
  };
  const pickedNote =
    picked.length >= pickCap(picked)
      ? "Every seat is filled; unpick someone to choose another."
      : withChild
        ? "Everyone you pick gets an invitation."
        : "Someone you pick joins the game at once, unless they've asked to be invited instead.";
  // A child picks from its household only (07 §1).
  const recentHere = child ? [] : (recent ?? []);

  const back = (to: Step) => () => {
    setProblem(null);
    setStep(to);
  };
  const Options = client === "loading" || client === null ? null : client.OptionsForm;

  return (
    <Page appName={appName} nav={<Link to="/">Home</Link>}>
      <h1 tabIndex={-1} ref={heading}>
        New game
      </h1>

      {step === "game" ? (
        <section className="stack" aria-labelledby="pick-heading">
          <h2 id="pick-heading">Choose a game</h2>
          {games === null ? (
            <div className="stack">
              <p role="status">{loadError ?? "Loading…"}</p>
              {loadError === null ? null : (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setAttempt((n) => n + 1);
                  }}
                >
                  Try again
                </button>
              )}
            </div>
          ) : offered(games).length === 0 ? (
            <p>No games are installed on this server.</p>
          ) : (
            <ul className="plain">
              {offered(games).map((game) => (
                <li key={game.type}>
                  <button
                    type="button"
                    className="game-row card"
                    onClick={() => {
                      choose(game);
                    }}
                  >
                    <GameIcon icon={game.icon} />
                    <span className="grow">
                      <span className="row-title">{game.name}</span>
                      <span className="hint">{game.description}</span>
                      <span className="hint">{playerRange(game)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {step === "options" && chosen !== null ? (
        <section className="stack" aria-labelledby="options-heading">
          <h2 id="options-heading">{chosen.name}: options</h2>
          {client === "loading" ? <p role="status">Loading…</p> : null}
          {client === null ? (
            <p role="alert" className="problem">
              This game can&apos;t be shown by this version of the app. Reload the page to update.
            </p>
          ) : null}
          {Options === null ? null : (
            <Options catalog={chosen.catalog} value={options} onChange={setOptions} />
          )}
          <div className="row">
            <button type="button" className="button secondary" onClick={back("game")}>
              Back
            </button>
            <button
              type="button"
              className="button"
              disabled={Options === null}
              onClick={() => {
                setStep("players");
              }}
            >
              Next
            </button>
          </div>
        </section>
      ) : null}

      {step === "players" && chosen !== null ? (
        <form
          className="stack"
          onSubmit={checkPlayers}
          noValidate
          aria-labelledby="players-heading"
        >
          <h2 id="players-heading">Who are you playing?</h2>
          {/* A game with a child has as many seats as people picked (06 §9.7 rule 2). */}
          {chosen.players.min < chosen.players.max && !withChild ? (
            <div className="field">
              <label htmlFor="seat-count">Number of players</label>
              <select
                id="seat-count"
                value={seats}
                onChange={(event) => {
                  setSeatCount(Number(event.target.value));
                }}
              >
                {Array.from(
                  { length: chosen.players.max - chosen.players.min + 1 },
                  (_, index) => chosen.players.min + index,
                ).map((count) => (
                  <option key={count} value={count}>
                    {String(count)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {householdHere.length > 0 ? (
            <fieldset className="card stack">
              <legend>
                <h3>Your household</h3>
              </legend>
              {householdHere.map((player) => pickBox(player.userId, householdName(player), null))}
            </fieldset>
          ) : null}
          {recentHere.length > 0 ? (
            <fieldset className="card stack">
              <legend>
                <h3>People you&apos;ve played</h3>
              </legend>
              {recentHere.map((player) =>
                pickBox(player.userId, player.displayName, lastPlayed(player.lastPlayedAt)),
              )}
            </fieldset>
          ) : null}
          {householdHere.length > 0 || recentHere.length > 0 ? (
            <p id="picked-note" className="hint">
              {pickedNote}
            </p>
          ) : null}
          {withChild ? (
            <p className="hint">Games with a child profile use picked players only.</p>
          ) : null}
          {(withChild ? [] : emails).map((email, index) => (
            <div className="field" key={index}>
              <label htmlFor={`player-${String(index)}`}>
                {seats === 2
                  ? "Their email address"
                  : `Player ${String(picked.length + index + 2)}'s email address`}
              </label>
              <input
                id={`player-${String(index)}`}
                type="email"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                aria-describedby="players-note players-problem"
                onChange={(event) => {
                  setEmails((now) =>
                    now.map((was, at) => (at === index ? event.target.value : was)),
                  );
                }}
              />
            </div>
          ))}
          {!withChild && emails.length > 0 ? (
            <p id="players-note" className="hint">
              {recentHere.length > 0 ? "Or type an address. " : ""}
              We&apos;ll email them an invitation from you, showing your name and email address. If
              they already play on {appName}, it waits in their list of games instead. Either way,
              you&apos;ll see them as invited until they accept.
            </p>
          ) : null}
          {!withChild && seats - 1 - picked.length > 0 ? (
            <div className="stack">
              <label className="check">
                <input
                  type="checkbox"
                  checked={withLink}
                  aria-describedby="link-note"
                  onChange={(event) => {
                    setWithLink(event.target.checked);
                    setProblem(null);
                  }}
                />
                <span className="check-text">Add a join link for the open seats</span>
              </label>
              <p id="link-note" className="hint">
                Leave an address empty and the link can fill that seat: share it in a group chat.
                Anyone with the link can see the game and join it, so share it only with people you
                know. The game then waits for you to press Start.
              </p>
            </div>
          ) : null}
          <Problem id="players-problem" message={problem} />
          <div className="row">
            <button type="button" className="button secondary" onClick={back("options")}>
              Back
            </button>
            <button type="submit" className="button">
              Review
            </button>
          </div>
        </form>
      ) : null}

      {step === "review" && chosen !== null ? (
        <section className="stack" aria-labelledby="review-heading">
          <h2 id="review-heading">Ready to create?</h2>
          <p>
            A {chosen.name} game for {String(gameSeats)} players.
            {invitedEmails.length === 0
              ? asksLink
                ? ""
                : withChild
                  ? " It starts once everyone you picked has accepted."
                  : " It starts as soon as you create it, unless someone you picked has asked to be invited instead."
              : ` Check the ${invitedEmails.length === 1 ? "address" : "addresses"}: we never say whether an address has an account, so a typo would send your invitation to someone else.`}
            {asksLink
              ? " You'll get a join link for the open seats to share; the game waits for you to press Start."
              : ""}
          </p>
          <ul className="plain">
            {picked.map((userId) => (
              <li key={userId} className="card">
                Playing with <strong>{nameOf(userId)}</strong>
              </li>
            ))}
            {invitedEmails.map((email) => (
              <li key={email} className="card">
                Check the address: <strong>{email}</strong>
              </li>
            ))}
          </ul>
          <Problem id="review-problem" message={problem} />
          <div className="row">
            <button type="button" className="button secondary" onClick={back("players")}>
              Back
            </button>
            <button
              type="button"
              className="button"
              disabled={pending}
              onClick={() => void create()}
            >
              {pending ? "Creating…" : "Create game"}
            </button>
          </div>
        </section>
      ) : null}
      {offering !== null && pushKey !== undefined ? (
        <PushOffer
          api={api}
          appName={appName}
          pushKey={pushKey}
          onDone={() => {
            navigate(offering);
          }}
        />
      ) : null}
    </Page>
  );
}
