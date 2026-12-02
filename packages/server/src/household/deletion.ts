/**
 * Deleting child profiles (docs/spec/04-data-model.md §Account deletion, 06 §9.3, §9.11; alpha
 * A33): on its own by its managing adult, and before the adult's own account. A resumable
 * sequence of idempotent steps, since D1 has no interactive transactions:
 *
 * 1. mark the deletion and delete the sessions and pairing code, so the profile is unusable (and
 *    an adult being deleted pauses their children, 06 §9.5);
 * 2. the game steps: resign or decline in its games under way, cancel the lobbies it created,
 *    leave or decline the others, each as the child's own transition, so no game waits for it;
 * 3–5. its blocks, past opponents, link rows and pairing code, the `account_deleted` and
 *    `child_deleted` events, then the row.
 *
 * Step 2 takes at most a per-runtime number of games per request (09 §3); whatever is left, a
 * game that kept losing races included, the sweep resumes (03 §8), and an adult whose children
 * aren't all gone yet is deleted by the sweep after them.
 */
import { leaveGames, type DepartureDeps } from "../games/departure.js";
import { logBackgroundFailure } from "../http/background.js";
import type { Platform } from "../platform.js";

export interface AccountDeletionOptions {
  readonly platform: Platform;
  readonly registry: DepartureDeps["registry"];
  readonly random: DepartureDeps["random"];
}

/** Where a transition's pushes run: a request's `waitUntil`, or the sweep's own wait. */
type Defer = DepartureDeps["defer"];

export interface AccountDeletion {
  /**
   * Deletes one child profile of `adultId`, its game steps taking at most `games` games now;
   * true when it is gone, false when the sweep finishes it.
   */
  child(child: ChildRef, games: number, defer: Defer): Promise<boolean>;
  /**
   * Starts deleting `adultId`'s own account by deleting their child profiles first (04 step 1),
   * all their game steps together taking at most `games` games now. True when every child is
   * gone and the adult's own deletion may go ahead; false when the adult is left marked for the
   * sweep, which deletes them once their children are gone.
   */
  childrenFirst(adultId: string, games: number, defer: Defer): Promise<boolean>;
  /**
   * The sweep's step (03 §8): resumes up to `games` games of unfinished deletions, children
   * first, then deletes the adults whose children are all gone. Returns how many accounts it
   * finished.
   */
  resume(games: number): Promise<number>;
}

interface ChildRef {
  readonly id: string;
  readonly adultId: string;
}

export function accountDeletion(options: AccountDeletionOptions): AccountDeletion {
  const { platform } = options;
  const { repos } = platform;
  const now = (): number => platform.now().getTime();
  const deps = (defer: Defer): DepartureDeps => ({ ...options, defer });

  /** Steps 2–5 of a child whose step 1 is done; how many games it looked at and whether it went. */
  async function finish(child: ChildRef, games: number, defer: Defer) {
    const left = await leaveGames(deps(defer), child.id, games);
    const gone = left.done && (await repos.household.finishChildDeletion(child, now()));
    return { games: left.games, gone };
  }

  return {
    async child(child, games, defer) {
      await repos.household.beginDeletion([child.id], now());
      return (await finish(child, games, defer)).gone;
    },

    async childrenFirst(adultId, games, defer) {
      const children = await repos.household.childIdsOf(adultId);
      if (children.length === 0) return true;
      // The adult goes unusable with their children, and stays marked until they are deleted.
      await repos.household.beginDeletion([adultId, ...children], now());
      let budget = games;
      let all = true;
      for (const id of children) {
        const done = await finish({ id, adultId }, budget, defer);
        budget = Math.max(0, budget - done.games);
        all &&= done.gone;
      }
      return all;
    },

    async resume(games) {
      const pending: Promise<unknown>[] = [];
      const defer: Defer = (task) => {
        pending.push(
          task().catch((error: unknown) => {
            logBackgroundFailure(platform, error);
          }),
        );
      };
      let budget = games;
      let finished = 0;
      try {
        for (const account of await repos.household.pendingDeletions(games + 1)) {
          if (account.kind === "child" && account.ownerUserId !== null) {
            const done = await finish(
              { id: account.id, adultId: account.ownerUserId },
              budget,
              defer,
            );
            budget = Math.max(0, budget - done.games);
            if (done.gone) finished++;
          } else if (account.kind === "human" && account.email !== null) {
            // Only once every child of theirs is gone (04 step 1). Step 1 again first: it is safe
            // to repeat, and marks any child the adult still made meanwhile, so it goes too.
            const children = await repos.household.childIdsOf(account.id);
            if (children.length > 0) {
              await repos.household.beginDeletion([account.id, ...children], now());
              continue;
            }
            await repos.users.deleteAccount(
              { id: account.id, email: account.email },
              { userId: account.id, type: "account_deleted", ipHash: null, createdAt: now() },
            );
            finished++;
          }
        }
      } finally {
        await Promise.all(pending);
      }
      return finished;
    },
  };
}
