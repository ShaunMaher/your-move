/**
 * The Worker's app and sweep with its per-invocation budgets (docs/spec/09-operations.md §3):
 * what one request or one Cron Trigger invocation may do, inside the Free plan's 50 D1 queries
 * per invocation.
 */
import {
  createApp,
  createDeletionSweep,
  createSweep,
  type InstalledGame,
  type OpenApiDocument,
  type Platform,
} from "@your-move/server";

/**
 * What one Cron Trigger invocation does at most (03 §7, §8; 09 §3 has the arithmetic): one overdue
 * lobby expired, one email-invite seat claimed, up to 100 expired join links and 100 expired pairing
 * codes deleted and 2 email nudges, at most 28 D1 queries. These and the caps below were set when
 * every statement of a batch was counted as a query; a batch counts as one, so they leave room,
 * and stay until the beta deployment has been measured (10).
 */
const WORKER_NUDGES_PER_RUN = 2;
const WORKER_CLAIMS_PER_RUN = 1;
const WORKER_LOBBIES_PER_RUN = 1;
/** Expired join links deleted per run: one query however many (09 §3). */
const WORKER_JOIN_LINKS_PER_RUN = 100;
/** Expired pairing codes one Worker sweep run deletes: one query, like the join links (09 §3). */
const WORKER_PAIRING_CODES_PER_RUN = 100;
/**
 * Email-invite seats the request completing onboarding claims at most (06 §6.4): 29 queries with
 * all 8 (09 §3); the sweep claims the rest.
 */
const WORKER_ONBOARDING_CLAIMS = 8;
/**
 * Lobbies one block changes at most (05 §Blocks): 2 queries each, 19 for the request (09 §3);
 * a repeat changes any left.
 */
const WORKER_BLOCK_LOBBIES = 6;
/**
 * Account deletion (04 §Account deletion, 09 §3): a request does step 1 only (mark, sign out); the
 * game steps and the finishing batches run in a Cron Trigger invocation of their own
 * (`DELETION_CRON`), 3 steps a run, at most 24 queries.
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
export function workerRuntime(
  platform: Platform,
  games: readonly InstalledGame[],
  openApiDocument: OpenApiDocument,
): Built {
  const app = createApp({
    platform,
    games,
    onboardingClaims: WORKER_ONBOARDING_CLAIMS,
    blockLobbies: WORKER_BLOCK_LOBBIES,
    deletionSteps: WORKER_DELETION_STEPS,
    openApiDocument,
  });
  // Hono sorts the routes into its matcher on the first match, whatever the path: have it done
  // here, at global scope, rather than by the first request (09 §3).
  app.router.match("GET", "/");
  return {
    app,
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
