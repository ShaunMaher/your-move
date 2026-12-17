/** The Worker passes its own budgets to the core (09 §3; alpha A17 review R2-7). */
import type { OpenApiDocument, Platform } from "@your-move/server";
import { describe, expect, it, vi } from "vitest";

const { createApp, createSweep, createDeletionSweep } = vi.hoisted(() => ({
  createApp: vi.fn(() => ({ router: { match: () => undefined } })),
  createSweep: vi.fn(() => () => Promise.resolve(null)),
  createDeletionSweep: vi.fn(() => () => Promise.resolve(null)),
}));
vi.mock("@your-move/server", () => ({ createApp, createSweep, createDeletionSweep }));

const { workerRuntime } = await import("./runtime.js");

describe("workerRuntime", () => {
  it("claims at most 8 seats at onboarding, runs 1 lobby, 1 claim and 2 nudges a sweep, and deletions apart (alpha A33)", () => {
    const platform = {} as Platform;
    const openApiDocument = {} as OpenApiDocument;
    workerRuntime(platform, [], openApiDocument);
    expect(createApp).toHaveBeenCalledWith({
      platform,
      games: [],
      onboardingClaims: 8,
      blockLobbies: 6,
      // A request's deletion does step 1 only (09 §3).
      deletionSteps: 0,
      openApiDocument,
    });
    expect(createSweep).toHaveBeenCalledWith({
      platform,
      games: [],
      nudgesPerRun: 2,
      claimsPerRun: 1,
      lobbiesPerRun: 1,
      joinLinksPerRun: 100,
      pairingCodesPerRun: 100,
      deletionStepsPerRun: 0,
    });
    expect(createDeletionSweep).toHaveBeenCalledWith({ platform, games: [], stepsPerRun: 3 });
  });
});
