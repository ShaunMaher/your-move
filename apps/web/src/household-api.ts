/**
 * The household calls Settings › Household makes (05 §Households and child profiles, 06 §9.2–§9.4,
 * §9.9; alpha A33, A34), settled like the game calls: a network failure has status 0, every other
 * failure carries the API's own error code. Only the typed API client is used (03 §1 principle 6).
 */
import type { ApiClient, Schema } from "@your-move/api-client";

import { settle } from "./game-api.js";

export type Child = Schema<"Child">;
export type ChildChange = Schema<"UpdateChild">;
export type StepUpPurpose = Schema<"StepUpOtp">["purpose"];
export type PairingCode = Schema<"PairingCode">;
export type ChildDevice = Schema<"ChildDevice">;
export type ChildGame = Schema<"ChildGame">;

export const listChildren = (api: ApiClient) => settle(api.GET("/api/v1/household/children"));

/** Adds a child profile with the consent given on its screen (`consent: true`, 06 §9.2). */
export const createChild = (api: ApiClient, displayName: string, stepUpCode?: string) =>
  settle(
    api.POST("/api/v1/household/children", {
      body: {
        displayName,
        consent: true,
        ...(stepUpCode === undefined ? {} : { stepUpCode }),
      },
    }),
  );

export const updateChild = (api: ApiClient, id: string, change: ChildChange) =>
  settle(api.PATCH("/api/v1/household/children/{id}", { params: { path: { id } }, body: change }));

export const deleteChild = (api: ApiClient, id: string) =>
  settle(api.DELETE("/api/v1/household/children/{id}", { params: { path: { id } } }));

/** Emails a code for one household action (06 §9.2). */
export const requestStepUpCode = (api: ApiClient, purpose: StepUpPurpose) =>
  settle(api.POST("/api/v1/me/step-up/otp", { body: { purpose } }));

/** The adult confirmation (06 §9.2): answers the updated account. */
export const confirmAdult = (api: ApiClient) =>
  settle(api.PATCH("/api/v1/me", { body: { adultAttested: true } }));

/** A new pairing code for one child (06 §9.4): an **adult** action, so it may need a step-up. */
export const createPairingCode = (api: ApiClient, id: string, stepUpCode?: string) =>
  settle(
    api.POST("/api/v1/household/children/{id}/pairing-code", {
      params: { path: { id } },
      body: stepUpCode === undefined ? {} : { stepUpCode },
    }),
  );

/** The child's signed-in devices (06 §9.9). */
export const listChildDevices = (api: ApiClient, id: string) =>
  settle(api.GET("/api/v1/household/children/{id}/devices", { params: { path: { id } } }));

export const signOutChildDevice = (api: ApiClient, id: string, sessionId: string) =>
  settle(
    api.DELETE("/api/v1/household/children/{id}/devices/{sessionId}", {
      params: { path: { id, sessionId } },
    }),
  );

export const signOutChildDevices = (api: ApiClient, id: string) =>
  settle(api.DELETE("/api/v1/household/children/{id}/devices", { params: { path: { id } } }));

/** The child's games, as the child sees who plays, with the public summary (06 §9.9). */
export const listChildGames = (api: ApiClient, id: string) =>
  settle(api.GET("/api/v1/household/children/{id}/games", { params: { path: { id } } }));

/** Takes the child out of one game: its Decline, Leave, Resign or Cancel (06 §9.9). */
export const takeChildOut = (api: ApiClient, id: string, gameId: string) =>
  settle(
    api.POST("/api/v1/household/children/{id}/games/{gameId}/leave", {
      params: { path: { id, gameId } },
      body: {},
    }),
  );
