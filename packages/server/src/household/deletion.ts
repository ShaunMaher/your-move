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
 *    `child_deleted` events, then the row, guarded on it holding no seat.
 *
 * Steps 2–5 take at most a per-runtime number of steps per request and per sweep run (09 §3), a
 * step being one game's departure or one account's finishing batch. The Worker's requests do step
 * 1 only (a budget of 0) and leave the rest to the sweep; whatever a request leaves, the sweep
 * resumes (03 §8), and an adult whose children aren't all gone yet is deleted by the sweep after
 * them. An account waiting more than a day raises the `account_deletion_stalled` alert (09 §5).
 */
import { installedVersions } from "../games/context.js";
import { type DepartureDeps, leaveGames, type StepBudget } from "../games/departure.js";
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
   * Deletes one child profile of `adultId`: step 1, then steps 2–5 taking at most `steps` steps
   * now (none on the Worker). True when it is gone, false when the sweep finishes it.
   */
  child(child: ChildRef, steps: number, defer: Defer): Promise<boolean>;
  /**
   * Starts deleting `adultId`'s own account by deleting their child profiles first (04 step 1):
   * the adult is marked first, so no child can be added from then on, then every child, and their
   * steps 2–5 together take at most `steps` steps now. True when every child is gone and the
   * adult's own deletion may go ahead; false when the adult is left marked for the sweep, which
   * deletes them once their children are gone.
   */
  childrenFirst(adultId: string, steps: number, defer: Defer): Promise<boolean>;
  /**
   * The sweep's step (03 §8): resumes unfinished deletions within `steps` steps, children first,
   * then deletes the adults whose children are all gone, and raises the stalled alert. Returns
   * how many accounts it finished.
   */
  resume(steps: number): Promise<number>;
}

interface ChildRef {
  readonly id: string;
  readonly adultId: string;
}

/** How long an account may wait to be deleted before the operator is alerted (09 §5). */
const STALLED_AFTER_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function accountDeletion(options: AccountDeletionOptions): AccountDeletion {
  const { platform } = options;
  const { repos } = platform;
  const now = (): number => platform.now().getTime();
  const deps = (defer: Defer): DepartureDeps => ({ ...options, defer });
  const installed = installedVersions(options.registry);
  const budgetOf = (steps: number): StepBudget => ({ steps, skipped: new Set() });

  /** Steps 2–5 of a child whose step 1 is done, within the budget; true when it went. */
  async function finish(child: ChildRef, budget: StepBudget, defer: Defer): Promise<boolean> {
    if (!(await leaveGames(deps(defer), child.id, budget)) || budget.steps === 0) return false;
    budget.steps--;
    return repos.household.finishChildDeletion(child, now(), installed);
  }

  /** The alert, at most once a UTC day, while any account has waited more than a day (09 §5). */
  async function alertStalled(at: number): Promise<void> {
    const stalled = await repos.household.stalledDeletions(at - STALLED_AFTER_MS);
    if (stalled === 0) return;
    const windowStart = Math.floor(at / DAY_MS) * DAY_MS;
    const [count] = await repos.rateLimits.hit([
      {
        key: "alert:account_deletion_stalled",
        windowStart,
        previousWindowStart: windowStart - DAY_MS,
        amount: 1,
      },
    ]);
    if (count?.current === 1) {
      platform.log.error("account deletions waiting more than a day", {
        alert: "account_deletion_stalled",
        accounts: stalled,
      });
    }
  }

  return {
    async child(child, steps, defer) {
      await repos.household.beginDeletion([child.id], now());
      if (steps === 0) return false;
      return finish(child, budgetOf(steps), defer);
    },

    async childrenFirst(adultId, steps, defer) {
      // The adult first: from here no child can be added (the insert's guard, 04), so the read
      // below sees every child there will be.
      await repos.household.beginDeletion([adultId], now());
      const children = await repos.household.childMarks(adultId);
      if (children.length === 0) return true;
      await repos.household.beginDeletion(
        children.map((child) => child.id),
        now(),
      );
      if (steps === 0) return false;
      const budget = budgetOf(steps);
      let all = true;
      for (const { id } of children) {
        all = (await finish({ id, adultId }, budget, defer)) && all;
      }
      return all;
    },

    async resume(steps) {
      const pending: Promise<unknown>[] = [];
      const defer: Defer = (task) => {
        pending.push(
          task().catch((error: unknown) => {
            logBackgroundFailure(platform, error);
          }),
        );
      };
      const budget = budgetOf(steps);
      let finished = 0;
      try {
        // Each account visited takes at least one step, or is passed over at the cost of a read.
        for (const account of await repos.household.pendingDeletions(steps)) {
          if (budget.steps === 0) break;
          if (account.kind === "child" && account.ownerUserId !== null) {
            const child = { id: account.id, adultId: account.ownerUserId };
            if (await finish(child, budget, defer)) finished++;
          } else if (account.kind === "human" && account.email !== null) {
            // Only once every child of theirs is gone (04 step 1). A child left unmarked (a request
            // that stopped between its two marks) is marked now, a step, and goes first.
            const children = await repos.household.childMarks(account.id);
            const unmarked = children.filter((child) => !child.marked).map((child) => child.id);
            if (unmarked.length > 0) {
              budget.steps--;
              await repos.household.beginDeletion(unmarked, now());
            }
            if (children.length > 0) continue;
            budget.steps--;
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
      await alertStalled(now());
      return finished;
    },
  };
}
