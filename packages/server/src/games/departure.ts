/**
 * Account deletion's game steps (docs/spec/04-data-model.md §Account deletion step 2, 02 §4):
 * the departing user resigns or declines in each `active` game where they are playing, cancels
 * the lobbies they created and leaves or declines the others, each as their own `write_token`
 * transition (03 §5.2) with the usual retries, so no game waits for an account that is gone.
 * Alpha A33 runs them for child profiles (06 §9.11); they take nothing of a child, so the adult
 * steps can use them as they are when M4 builds them.
 */
import type { Text } from "@your-move/sdk";

import type { GameWriteSet, LoadedGame } from "../db/repositories.js";
import type { Platform } from "../platform.js";
import { sendTransitionPushes } from "../push/notify.js";
import { gameContext, installedVersions } from "./context.js";
import { loadCurrent } from "./expiry.js";
import { departure, isModuleOutcome, SERVER_ATTEMPTS } from "./lifecycle.js";
import type { RandomFactory } from "./random.js";
import type { GameRegistry } from "./registry.js";

export interface DepartureDeps {
  readonly platform: Platform;
  readonly registry: GameRegistry;
  readonly random: RandomFactory;
  /**
   * Runs a transition's pushes after the work (a request's `waitUntil`, or at once in the sweep);
   * a failure is the task's own to log.
   */
  readonly defer: (task: () => Promise<unknown>) => void;
}

/**
 * What one run of deletions may still do (09 §3): `steps` left, each a game's step or an account's
 * finishing batch, and the games whose step failed or kept losing races in this run, which it
 * passes over so that one game that always fails can't take the whole budget.
 */
export interface StepBudget {
  steps: number;
  readonly skipped: Set<string>;
}

/** The error's class for a log line, never its message (09 §5). */
function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * Takes `userId` out of their games, oldest first, one step of `budget` each, passing over the
 * games already skipped in this run. A game whose every attempt lost a race, or that failed, is
 * skipped for the rest of the run and stays for the next. True once the user holds nothing that
 * could hold a game up. Orphaned games (02 §7.3) are left to the orphan sweep and never hold the
 * deletion up.
 */
export async function leaveGames(
  deps: DepartureDeps,
  userId: string,
  budget: StepBudget,
): Promise<boolean> {
  const { platform } = deps;
  const { repos, log } = platform;
  const ids = await repos.games.departures(
    userId,
    installedVersions(deps.registry),
    budget.steps + budget.skipped.size + 1,
  );
  const fresh = ids.filter((id) => !budget.skipped.has(id));
  // Anything skipped, or past what this budget reaches, is left for later.
  let left = fresh.length < ids.length || fresh.length > budget.steps;
  for (const gameId of fresh.slice(0, budget.steps)) {
    budget.steps--;
    try {
      if (await leaveOne(deps, gameId, userId)) continue;
    } catch (error) {
      log.warn("account deletion's game step failed", { errorClass: errorClass(error) });
    }
    left = true;
    budget.skipped.add(gameId);
  }
  return !left;
}

/** One game's step from a fresh read, retried on a lost race (03 §5.2); true once nothing is left. */
async function leaveOne(deps: DepartureDeps, gameId: string, userId: string): Promise<boolean> {
  const outcome = await depart(deps, gameId, userId, "system");
  if (outcome !== "stale") return true;
  deps.platform.log.warn("account deletion's game step kept losing races", {
    attempts: SERVER_ATTEMPTS,
  });
  return false;
}

/**
 * Takes `userId` out of one game as their own transition (02 §4): a resign or the decline rule in
 * a game under way, Cancel, Leave or Decline in a lobby, whichever applies, from a fresh read and
 * retried on a lost race (03 §5.2). `via` is how the transition is recorded (04
 * `game_actions.via`): `system` for account deletion, `app` when the managing adult takes a child
 * out (06 §9.9). `left` when it was written, `nothing` when nothing applies (no seat that could
 * hold the game up), `missing` when the user holds no row in the game, `stale` when every attempt
 * lost.
 */
export async function depart(
  deps: DepartureDeps,
  gameId: string,
  userId: string,
  via: "app" | "system",
): Promise<"left" | "nothing" | "missing" | "stale"> {
  const { repos } = deps.platform;
  for (let attempt = 0; attempt < SERVER_ATTEMPTS; attempt++) {
    const now = deps.platform.now().getTime();
    // An overdue lobby is expired first, which takes it out of the step (03 §8).
    const loaded = await loadCurrent(repos, gameId, userId, now);
    const row = loaded?.players.find((player) => player.userId === userId);
    if (loaded === null || row === undefined) return "missing";
    const outcome = departure(gameContext(loaded, deps.registry, deps.random), row, now, via);
    if (outcome === null) return "nothing";
    const writes = isModuleOutcome(outcome) ? outcome.writes : outcome;
    if ((await repos.games.applyTransition(gameId, loaded.game.version, writes)) === "ok") {
      notify(deps, loaded, writes, userId, isModuleOutcome(outcome) ? outcome.describe : null);
      return "left";
    }
  }
  return "stale";
}

/**
 * The others hear of a resign or a decline in a game under way as of any (03 §7); a lobby's
 * cancel, leave or decline reaches them as realtime only, with no push or email (04 step 2).
 */
function notify(
  deps: DepartureDeps,
  before: LoadedGame,
  writes: GameWriteSet,
  userId: string,
  describe: Text | null,
): void {
  const { platform } = deps;
  if (before.game.status !== "active" || !platform.push.enabled) return;
  deps.defer(() =>
    sendTransitionPushes(platform, { before, writes, actorUserId: userId, describe }),
  );
}
