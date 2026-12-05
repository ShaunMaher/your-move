/**
 * The Worker's app and sweep with its per-invocation budgets (docs/spec/09-operations.md §3):
 * what one request or one Cron Trigger invocation may do, inside the Free plan's per-invocation D1
 * query limit. Re-measured at the first Workers deployment (10).
 */
import {
  createApp,
  createDeletionSweep,
  createSweep,
  type InstalledGame,
  type Platform,
} from "@your-move/server";

/**
 * What one Cron Trigger invocation does at most (03 §7, §8; 09 §3 has the arithmetic): one overdue
 * lobby expired (at most 4 statements and one per typed address), one email-invite seat claimed
 * (5), up to 100 expired join links deleted (1), up to 100 expired pairing codes deleted (1) and 2
 * email nudges (10 each, and up to 5 per run), 37 for a two-seat game.
 */
const WORKER_NUDGES_PER_RUN = 2;
const WORKER_CLAIMS_PER_RUN = 1;
const WORKER_LOBBIES_PER_RUN = 1;
/** Expired join links deleted per run: one statement however many (09 §3). */
const WORKER_JOIN_LINKS_PER_RUN = 100;
/** Expired pairing codes one Worker sweep run deletes: one statement, like the join links (09 §3). */
const WORKER_PAIRING_CODES_PER_RUN = 100;
/**
 * Email-invite seats the request completing onboarding claims at most (06 §6.4): 4 statements
 * each, so 8 keep the request at about 36 (09 §3); the sweep claims the rest.
 */
const WORKER_ONBOARDING_CLAIMS = 8;
/**
 * Lobbies one block changes at most (05 §Blocks): about 6 statements each, so 6 keep the request at
 * about 44 (09 §3); a repeat changes any left.
 */
const WORKER_BLOCK_LOBBIES = 6;
/**
 * Account deletion (04 §Account deletion, 09 §3): a request does step 1 only (mark, sign out), so
 * its statements stay those of the mark; the game steps and the finishing batches run in a Cron
 * Trigger invocation of their own (`DELETION_CRON`), 3 steps a run: at most 4 for the list and the
 * stalled alert, 1 read per account visited and about 14 per step (a game's load, its transition
 * and its push; an account's finishing batch is fewer), about 49 in all.
 */
const WORKER_DELETION_STEPS = 0;
const WORKER_DELETION_STEPS_PER_RUN = 3;

export interface Built {
  readonly app: ReturnType<typeof createApp>;
  readonly sweep: ReturnType<typeof createSweep>;
  /** The deletion step, run by its own Cron Trigger (`DELETION_CRON`). */
  readonly deletions: ReturnType<typeof createDeletionSweep>;
}

/** The core app and sweeps over the Worker's platform, with the Worker's budgets. */
export function workerRuntime(platform: Platform, games: readonly InstalledGame[]): Built {
  return {
    app: createApp({
      platform,
      games,
      onboardingClaims: WORKER_ONBOARDING_CLAIMS,
      blockLobbies: WORKER_BLOCK_LOBBIES,
      deletionSteps: WORKER_DELETION_STEPS,
    }),
    sweep: createSweep({
      platform,
      games,
      nudgesPerRun: WORKER_NUDGES_PER_RUN,
      claimsPerRun: WORKER_CLAIMS_PER_RUN,
      lobbiesPerRun: WORKER_LOBBIES_PER_RUN,
      joinLinksPerRun: WORKER_JOIN_LINKS_PER_RUN,
      pairingCodesPerRun: WORKER_PAIRING_CODES_PER_RUN,
      // Run apart, below.
      deletionStepsPerRun: 0,
    }),
    deletions: createDeletionSweep({
      platform,
      games,
      stepsPerRun: WORKER_DELETION_STEPS_PER_RUN,
    }),
  };
}
