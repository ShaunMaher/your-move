/**
 * A child's games, in Settings › Household (07 §1, 06 §9.9, alpha A36): each with who plays, as the
 * child sees them, and the public summary only, never the child's own view (04 invariant 4); and
 * **Take <name> out of this game**, confirmed, which is the child's own Decline, Leave, Resign or
 * Cancel. Kept in the reduced Household while child profiles are off (06 §9.1).
 */
import type { ApiClient } from "@your-move/api-client";
import { formatText } from "@your-move/sdk/client";
import { useCallback, useEffect, useState } from "react";

import { loadCatalog } from "../catalog.js";
import { Dialog } from "../Dialog.js";
import { DELETED_PLAYER, endReasonText } from "../game-text.js";
import { type Child, type ChildGame, listChildGames, takeChildOut } from "../household-api.js";
import { problemOf } from "./adult-action.js";
import { Problem } from "./Problem.js";

type Text = Parameters<typeof formatText>[0];

/** The players' names by seat, for the summary's placeholders (02 §5). */
function textOf(text: Text, players: ChildGame["players"]): string {
  const seats = Math.max(0, ...players.map((player) => (player.seat ?? -1) + 1));
  const names = Array.from({ length: seats }, (_, seat) => {
    const player = players.find((row) => row.seat === seat);
    if (player === undefined) return "A player";
    return player.displayName ?? (player.userId === undefined ? DELETED_PLAYER : "A player");
  });
  return formatText(text, names);
}

/** Whether the child still holds a place there that taking it out would end. */
function stillIn(game: ChildGame, childId: string): boolean {
  if (game.status !== "lobby" && game.status !== "active") return false;
  const row = game.players.find((player) => player.userId === childId);
  return row !== undefined && ["invited", "joined", "playing"].includes(row.state);
}

/**
 * Who else plays, by name, as the child sees them: a row never joined has no name for anyone (05
 * §Who sees what), so an invitation reads "Invited player", as in the game list.
 */
function othersOf(game: ChildGame, childId: string): string {
  const names = game.players
    .filter(
      (player) =>
        player.userId !== childId && player.state !== "declined" && player.state !== "removed",
    )
    .map(
      (player) =>
        player.displayName ?? (player.state === "invited" ? "Invited player" : "A player"),
    );
  if (names.length === 0) return "No one yet";
  if (names.length === 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

export function ChildGames({
  api,
  child,
  onClose,
  onSessionLost,
}: {
  readonly api: ApiClient;
  readonly child: Child;
  readonly onClose: () => void;
  readonly onSessionLost: () => void;
}) {
  const [games, setGames] = useState<readonly ChildGame[] | null>(null);
  const [gameNames, setGameNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const name = child.displayName;

  const show = useCallback(
    (result: Awaited<ReturnType<typeof listChildGames>>) => {
      if (result.ok) setGames(result.data.games);
      else if (result.status === 401) onSessionLost();
      else setProblem(problemOf(result));
    },
    [onSessionLost],
  );

  useEffect(() => {
    void listChildGames(api, child.id).then(show);
  }, [api, child.id, show]);

  // The game types' names; without them, a game shows its type id.
  useEffect(() => {
    let cancelled = false;
    void loadCatalog(api).then((result) => {
      if (!cancelled && result.ok) {
        setGameNames(new Map(result.data.games.map((game) => [game.type, game.name])));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api]);

  async function takeOut(game: ChildGame) {
    if (pending) return;
    setPending(true);
    setProblem(null);
    setDone(null);
    const result = await takeChildOut(api, child.id, game.id);
    setPending(false);
    setConfirming(null);
    // Already out (it ended, or the child left meanwhile) is as good as done.
    if (result.ok || result.status === 404 || result.code === "WRONG_STATUS") {
      setDone(`Took ${name} out of the game.`);
      show(await listChildGames(api, child.id));
    } else if (result.status === 401) onSessionLost();
    else setProblem(problemOf(result));
  }

  return (
    <Dialog title={`${name}'s games`} variant="drawer" dismissible={!pending} onClose={onClose}>
      <p role="status" className={done === null ? "visually-hidden" : undefined}>
        {done}
      </p>
      {games === null ? (
        problem === null ? (
          <p role="status">Loading…</p>
        ) : null
      ) : games.length === 0 ? (
        <p>{name} has no games.</p>
      ) : (
        <ul className="plain stack">
          {games.map((game) => {
            const gameName = gameNames.get(game.gameType) ?? game.gameType;
            const status =
              game.status === "lobby" || game.status === "active"
                ? textOf(game.summary.headline, game.players)
                : endReasonText(game.endReason, game.status) ||
                  textOf(game.summary.headline, game.players);
            return (
              <li key={game.id} className="stack">
                <span>
                  {gameName} with {othersOf(game, child.id)}
                  <br />
                  <span className="hint">{status}</span>
                </span>
                {!stillIn(game, child.id) ? null : confirming === game.id ? (
                  <div className="stack" role="group" aria-labelledby={`take-out-${game.id}`}>
                    <p id={`take-out-${game.id}`}>
                      Take {name} out of this game? Before {name}&apos;s first move, {name}{" "}
                      declines; once {name} has moved, {name} resigns; if {name} created it and it
                      hasn&apos;t started, it&apos;s cancelled.
                    </p>
                    <div className="row">
                      <button
                        type="button"
                        className="button danger"
                        disabled={pending}
                        onClick={() => void takeOut(game)}
                      >
                        {pending ? "Taking out…" : `Take ${name} out`}
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        disabled={pending}
                        onClick={() => {
                          setConfirming(null);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="button secondary"
                    disabled={pending}
                    onClick={() => {
                      setConfirming(game.id);
                      setDone(null);
                    }}
                  >
                    Take {name} out of this game
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Problem id={`games-${child.id}-problem`} message={problem} />
      <button type="button" className="button secondary" disabled={pending} onClick={onClose}>
        Close
      </button>
    </Dialog>
  );
}
