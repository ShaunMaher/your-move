/** The Worker's Cron Trigger outcome (03 §8, 09 §3; alpha A6 review P2-6). */
import type { SweepReport } from "@your-move/server";
import { describe, expect, it, vi } from "vitest";

import { DELETION_CRON, runScheduled, type ScheduledRuns } from "./scheduled.js";

const clean: SweepReport = {
  lobbies: 1,
  claims: { claimed: 1, skipped: 0 },
  joinLinks: 0,
  pairingCodes: 0,
  nudges: { due: 1, sent: 1, failed: 0, skipped: 0, capped: false },
  deletions: 0,
};

function controller(cron = "*/15 * * * *") {
  return { cron, noRetry: vi.fn() };
}

/** The runs, with the sweep answering `report` and the deletion step `deletions`. */
function runs(report: SweepReport, deletions: number | null = 0): ScheduledRuns {
  return { sweep: () => Promise.resolve(report), deletions: () => Promise.resolve(deletions) };
}

describe("runScheduled", () => {
  it("ends cleanly when the sweep ran every step and no nudge failed", async () => {
    const control = controller();
    await expect(runScheduled(control, runs(clean))).resolves.toBeUndefined();
    expect(control.noRetry).not.toHaveBeenCalled();
  });

  it("ends cleanly, without touching retries, when the daily cap stopped the run", async () => {
    const capped: SweepReport = {
      ...clean,
      nudges: { sent: 0, failed: 0, skipped: 0, capped: true },
    };
    const control = controller();
    await expect(runScheduled(control, runs(capped))).resolves.toBeUndefined();
    expect(control.noRetry).not.toHaveBeenCalled();
  });

  it.each<[string, SweepReport | null]>([
    ["a failed nudge step", { ...clean, nudges: null }],
    ["a failed claim step", { ...clean, claims: null }],
    ["a failed lobby step", { ...clean, lobbies: null }],
    ["a failed deletion step", { ...clean, deletions: null }],
    ["a failed join-link step", { ...clean, joinLinks: null }],
    ["a failed pairing-code step (alpha A34)", { ...clean, pairingCodes: null }],
    [
      "a failed nudge",
      { ...clean, nudges: { due: 2, sent: 1, failed: 1, skipped: 0, capped: false } },
    ],
    ["a Worker that couldn't be built", null],
  ])("fails the invocation, without a retry, after %s", async (_name, report) => {
    const control = controller();
    await expect(runScheduled(control, report === null ? null : runs(report))).rejects.toThrow(
      "did not complete cleanly",
    );
    expect(control.noRetry).toHaveBeenCalledOnce();
  });

  it("runs only the deletion step on its own trigger, and fails the invocation when it failed (alpha A33)", async () => {
    const sweep = vi.fn(() => Promise.resolve(clean));
    const control = controller(DELETION_CRON);
    await runScheduled(control, { sweep, deletions: () => Promise.resolve(2) });
    expect(sweep).not.toHaveBeenCalled();
    expect(control.noRetry).not.toHaveBeenCalled();
    for (const failed of [runs(clean, null), null]) {
      const again = controller(DELETION_CRON);
      await expect(runScheduled(again, failed)).rejects.toThrow("did not complete cleanly");
      expect(again.noRetry).toHaveBeenCalledOnce();
    }
  });
});
