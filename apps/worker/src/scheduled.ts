/**
 * The Worker's Cron Trigger runs (docs/spec/03-architecture.md §8, 09 §3): the sweep every 15
 * minutes, and the account-deletion step in an invocation of its own (`DELETION_CRON`), since the
 * sweep's other steps already take most of one invocation's D1 statements. Each logs its own
 * failures and never rejects; a run with any (or a Worker that couldn't be built) is reported as a
 * failed invocation, so it shows in the trigger's history, and isn't retried: the next run is 15
 * minutes away and every step is idempotent.
 */
import type { Sweep } from "@your-move/server";

/** The deletion step's Cron Trigger (wrangler.example.toml): between the sweep's runs. */
export const DELETION_CRON = "7,22,37,52 * * * *";

/** The part of the runtime's `ScheduledController` used here. */
interface Controller {
  readonly cron: string;
  noRetry(): void;
}

/** What the invocation runs: the sweep, and the deletion step on its own. */
export interface ScheduledRuns {
  readonly sweep: Sweep;
  readonly deletions: () => Promise<number | null>;
}

export async function runScheduled(
  controller: Controller,
  runs: ScheduledRuns | null,
): Promise<void> {
  if (controller.cron === DELETION_CRON) {
    if ((runs === null ? null : await runs.deletions()) === null) fail(controller);
    return;
  }
  const report = runs === null ? null : await runs.sweep();
  const nudges = report?.nudges ?? null;
  if (
    report?.lobbies == null ||
    report.claims === null ||
    report.joinLinks === null ||
    report.pairingCodes === null ||
    report.deletions === null ||
    nudges === null ||
    nudges.failed > 0
  ) {
    fail(controller);
  }
}

function fail(controller: Controller): never {
  controller.noRetry();
  throw new Error("the sweep did not complete cleanly; its log says why");
}
