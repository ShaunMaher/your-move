/**
 * The game calls the shell makes (05 §Games), each settled into a result the screens can show
 * without knowing HTTP. Only the typed API client is used (03 §1 principle 6). A network failure
 * has status 0; every other failure carries the API's own error code.
 */
import type { ApiClient, Schema } from "@your-move/api-client";
import type { GameEnvelope } from "@your-move/sdk";

export type { GameEnvelope };

export type Catalog = Schema<"Catalog">;
export type CatalogGame = Catalog["games"][number];
export type GameSummary = Schema<"GameSummary">;
export type GameWithView = Schema<"GameWithView">;
export type Player = GameEnvelope["players"][number];
export type HistoryItem = Schema<"HistoryItem">;
export type CreateGameRequest = Schema<"CreateGameRequest">;
export type RecentPlayer = Schema<"RecentPlayers">["players"][number];
export type HouseholdPlayer = Schema<"HouseholdPlayers">["players"][number];
export type JoinPreview = Schema<"JoinPreview">["game"];
export type BlockedPlayer = Schema<"BlockList">["blocks"][number];

/**
 * A game and the viewer's view, with the envelope as the SDK types it (what a board is given). The
 * generated type marks `options` optional where the SDK's requires the key; the key is set
 * explicitly here (its value is whatever the server sent, `unknown` either way).
 */
export function adapt(answer: GameWithView): { game: GameEnvelope; view: unknown } {
  return { game: { ...answer.game, options: answer.game.options }, view: answer.view ?? null };
}

export type Call<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      /** 0: the request never got an answer. */
      readonly status: number;
      readonly code: string;
      readonly detail?: unknown;
      readonly message?: string;
    };

interface Settled<T> {
  readonly data?: T;
  readonly error?: unknown;
  readonly response: Response;
}

function errorOf(error: unknown): { code?: string; message?: string; detail?: unknown } {
  if (typeof error !== "object" || error === null || !("error" in error)) return {};
  const inner = error.error;
  if (typeof inner !== "object" || inner === null) return {};
  return {
    ...("code" in inner && typeof inner.code === "string" ? { code: inner.code } : {}),
    ...("message" in inner && typeof inner.message === "string" ? { message: inner.message } : {}),
    ...("detail" in inner ? { detail: inner.detail } : {}),
  };
}

export async function settle<T>(request: Promise<Settled<T>>): Promise<Call<T>> {
  try {
    const { data, error, response } = await request;
    if (response.ok) return { ok: true, data: data as T };
    const { code, message, detail } = errorOf(error);
    return {
      ok: false,
      status: response.status,
      code: code ?? (response.status === 429 ? "RATE_LIMITED" : "FAILED"),
      ...(message === undefined ? {} : { message }),
      ...(detail === undefined ? {} : { detail }),
    };
  } catch {
    return { ok: false, status: 0, code: "OFFLINE" };
  }
}

/** `invitations: "hidden"` lists only the collapsed hidden invitations (06 §6.7), excluded otherwise. */
export const listGames = (api: ApiClient, cursor?: string, invitations?: "hidden") =>
  settle(
    api.GET("/api/v1/games", {
      params: {
        query: {
          ...(cursor === undefined ? {} : { cursor }),
          ...(invitations === undefined ? {} : { invitations }),
        },
      },
    }),
  );

export const loadCatalogFrom = (api: ApiClient) => settle(api.GET("/api/v1/catalog"));

export const getGame = (api: ApiClient, id: string) =>
  settle(api.GET("/api/v1/games/{id}", { params: { path: { id } } }));

export const getHistory = (api: ApiClient, id: string, cursor?: string) =>
  settle(
    api.GET("/api/v1/games/{id}/history", {
      params: { path: { id }, ...(cursor === undefined ? {} : { query: { cursor } }) },
    }),
  );

export const createGame = (api: ApiClient, body: CreateGameRequest) =>
  settle(api.POST("/api/v1/games", { body }));

/**
 * A finished game's rematch (05 `POST /api/v1/games/:id/rematch`): created now (`201`), or the one
 * that exists (`200`), with your invitation in it accepted.
 */
export const rematchGame = (api: ApiClient, id: string) =>
  settle(api.POST("/api/v1/games/{id}/rematch", { params: { path: { id } }, body: {} }));

/**
 * The creator of a finished game adds a link joiner to their players (05 `add-player`): `204`,
 * the same whether or not a block stopped the pair.
 */
export const addPlayer = (api: ApiClient, id: string, userId: string) =>
  settle(api.POST("/api/v1/games/{id}/add-player", { params: { path: { id } }, body: { userId } }));

/** The creator makes or rotates the lobby's join link: its URL, shown only now (05). */
export const createJoinLink = (api: ApiClient, id: string) =>
  settle(api.POST("/api/v1/games/{id}/join-link", { params: { path: { id } }, body: {} }));

/** The creator revokes the lobby's join link (05). */
export const revokeJoinLink = (api: ApiClient, id: string) =>
  settle(api.DELETE("/api/v1/games/{id}/join-link", { params: { path: { id } } }));

/** The creator removes a lobby seat (05 `POST /api/v1/games/:id/remove-seat`). */
export const removeSeat = (api: ApiClient, id: string, expectedVersion: number, playerId: string) =>
  settle(
    api.POST("/api/v1/games/{id}/remove-seat", {
      params: { path: { id } },
      body: { expectedVersion, playerId },
    }),
  );

/** What a join link is for (05 `POST /api/v1/join/lookup`); joins nothing. */
export const lookUpJoinLink = (api: ApiClient, token: string) =>
  settle(api.POST("/api/v1/join/lookup", { body: { token } }));

/** Takes a seat through a join link, or accepts your invitation in its game (05). */
export const joinGame = (api: ApiClient, token: string) =>
  settle(api.POST("/api/v1/join", { body: { token } }));

/** Your past opponents, to pick for a new game (05 `GET /api/v1/players/recent`). */
export const listRecentPlayers = (api: ApiClient) => settle(api.GET("/api/v1/players/recent"));

/** Who you may pick in a game with a child: your household (06 §9.6, 05). */
export const listHouseholdPlayers = (api: ApiClient) =>
  settle(api.GET("/api/v1/players/household"));

/** One page of the people you've blocked, newest first (05 `GET /api/v1/blocks`). */
export const listBlocks = (api: ApiClient, cursor?: string) =>
  settle(api.GET("/api/v1/blocks", { params: { query: cursor === undefined ? {} : { cursor } } }));

/** Blocks someone (05 `POST /api/v1/blocks`): `204`, also when they were already blocked. */
export const blockPlayer = (api: ApiClient, userId: string) =>
  settle(api.POST("/api/v1/blocks", { body: { userId } }));

/** Lifts your block (05 `DELETE /api/v1/blocks/:userId`). */
export const unblockPlayer = (api: ApiClient, userId: string) =>
  settle(api.DELETE("/api/v1/blocks/{userId}", { params: { path: { userId } } }));

export const markSeen = (api: ApiClient, id: string, version: number) =>
  settle(api.POST("/api/v1/games/{id}/seen", { params: { path: { id } }, body: { version } }));

export const submitAction = (
  api: ApiClient,
  id: string,
  expectedVersion: number,
  action: unknown,
) =>
  settle(
    api.POST("/api/v1/games/{id}/actions", {
      params: { path: { id } },
      body: { expectedVersion, action },
    }),
  );

export const previewAction = (api: ApiClient, id: string, action: unknown) =>
  settle(api.POST("/api/v1/games/{id}/preview", { params: { path: { id } }, body: { action } }));

/** The lifecycle transitions (05): each takes the version the client last saw. */
export type Transition = "start" | "accept" | "decline" | "cancel" | "resign";

/**
 * `data` is the new game and view, or `undefined` for the one `204`: a lobby decline, after which
 * the caller is no longer a member.
 */
export function transition(
  api: ApiClient,
  verb: Transition,
  id: string,
  expectedVersion: number,
): Promise<Call<GameWithView | undefined>> {
  const options = { params: { path: { id } }, body: { expectedVersion } };
  switch (verb) {
    case "start":
      return settle(api.POST("/api/v1/games/{id}/start", options));
    case "accept":
      return settle(api.POST("/api/v1/games/{id}/accept", options));
    case "decline":
      return settle(api.POST("/api/v1/games/{id}/decline", options));
    case "cancel":
      return settle(api.POST("/api/v1/games/{id}/cancel", options));
    case "resign":
      return settle(api.POST("/api/v1/games/{id}/resign", options));
  }
}
