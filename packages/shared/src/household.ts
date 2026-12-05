/**
 * Managing child profiles (docs/spec/05-api.md §Households and child profiles, 06 §9.2, §9.3;
 * alpha A33): list, create, change and delete the viewer's own child profiles. Session only, an
 * adult's session only (a child profile gets `403 CHILD_NOT_ALLOWED`). With `CHILD_PROFILES` off
 * every route here is the `404` of an unregistered path, except the list and the delete for an
 * adult who manages child profiles (06 §9.1).
 */
import { createRoute, z } from "@hono/zod-openapi";
import { gameEnvelopeSchema, textSchema } from "@your-move/sdk";

import { EmptyObjectSchema } from "./auth.js";
import { errors } from "./error-responses.js";
import { API_V1 } from "./routes.js";

/**
 * The version of the consent wording the server stores with a child profile's consent (06 §9.2):
 * raised whenever the wording changes, which asks every managing adult to give it again. The
 * wording itself is the web app's consent screen (`apps/web/src/household-consent.ts`); the two
 * change together.
 *
 * LEGAL: pending. The wording is a placeholder until the legal review of Q20b (10, A37).
 */
export const CHILD_CONSENT_VERSION = "1";

/**
 * The consent wordings that are placeholders (LEGAL: pending): while {@link CHILD_CONSENT_VERSION}
 * is one of them, the server warns at startup if `CHILD_PROFILES` is on (alpha A33 review S-3).
 * The legal review (A37) brings the final wording under a new version, which isn't listed here.
 */
export const CHILD_CONSENT_PLACEHOLDERS: ReadonlySet<string> = new Set(["1"]);

const SESSION = [{ sessionCookie: [] }];

const COMMON_ERRORS = {
  400: "Invalid request (`BAD_REQUEST`).",
  401: "No valid session (`UNAUTHENTICATED`).",
  500: "Unexpected error.",
} as const;

const BODY_ERRORS = {
  413: "Body over 16 kB (`TOO_LARGE`).",
  415: "A body that isn't `application/json` (`UNSUPPORTED_MEDIA_TYPE`).",
} as const;

const NOT_FOUND =
  "Not one of your child profiles (`NOT_FOUND`); with `CHILD_PROFILES` off, also the `404` of an unregistered path (06 §9.1).";

const ChildId = z.string().min(1).max(64);

const DisplayName = z.string().max(256).openapi({
  description:
    "1–24 characters; no links, addresses, long digit runs or reserved words (06 §5.1). Others in the household and in households the child is let through see it: not the child's full name.",
});

const StepUpCode = z.string().max(32).openapi({
  description:
    "The emailed step-up code of the route's purpose (`POST /api/v1/me/step-up/otp`), needed outside the session's 10-minute household step-up window (06 §9.2). A verified code opens the window. Inside the window (or, for a pairing code, within 15 minutes of the session's sign-in) a code sent is neither checked nor used up.",
});

const ChildSettingsSchema = z
  .object({
    notifications: z.boolean().openapi({
      description:
        "Whether the child's devices may receive push notifications (06 §9.10). Off by default.",
    }),
    theme: z
      .enum(["system", "light", "dark"])
      .openapi({ description: "The child's colour theme (07 §5)." }),
  })
  .strict()
  .openapi("ChildSettings");

/** One child profile as the managing adult sees it (05 `GET /api/v1/household/children`). */
export const ChildSchema = z
  .object({
    id: z.string(),
    displayName: z.string(),
    settings: ChildSettingsSchema,
    consentRequired: z.boolean().openapi({
      description:
        "True while the child's consent was given to an older wording: every **adult** action for the child answers `403 CONSENT_REQUIRED` until `PATCH … { consent: true }` (06 §9.2).",
    }),
    createdAt: z.number().int().openapi({ description: "ms since the epoch." }),
    deviceCount: z
      .number()
      .int()
      .openapi({ description: "How many devices are signed in to the profile." }),
  })
  .strict()
  .openapi("Child");

export const ChildListSchema = z
  .object({ children: z.array(ChildSchema) })
  .strict()
  .openapi("ChildList");

export const CreateChildBodySchema = z
  .object({
    displayName: DisplayName,
    consent: z.literal(true).openapi({
      description:
        "The adult's consent of 06 §9.2, given on its own screen; anything but `true` is `400`. The server stores the time and its own `CHILD_CONSENT_VERSION`.",
    }),
    stepUpCode: StepUpCode.optional(),
  })
  .strict()
  .openapi("CreateChild");

export const CreatedChildSchema = z
  .object({ id: z.string(), displayName: z.string() })
  .strict()
  .openapi("CreatedChild");

export const UpdateChildBodySchema = z
  .object({
    displayName: DisplayName.optional(),
    settings: z
      .object({
        notifications: ChildSettingsSchema.shape.notifications.optional(),
        theme: ChildSettingsSchema.shape.theme.optional(),
      })
      .strict()
      .optional(),
    consent: z.literal(true).optional().openapi({
      description:
        "Gives the consent again to the current wording (06 §9.2): an **adult** action (purpose `household`), storing the time and the current `CHILD_CONSENT_VERSION`.",
    }),
    stepUpCode: StepUpCode.optional(),
  })
  .strict()
  .openapi("UpdateChild");

const ChildParams = z.object({ id: ChildId }).strict();

const ADULT_GATES =
  "`ONBOARDING_REQUIRED` (onboarding incomplete, or a re-prompt after a `MIN_AGE` rise), `ADULT_CONFIRMATION_REQUIRED` (no adult confirmation for the current `adultAge`), `STEP_UP_REQUIRED` (no `stepUpCode` outside the household step-up window)";

export const listChildrenRoute = createRoute({
  operationId: "listChildren",
  "x-scope": "session",
  security: SESSION,
  method: "get",
  path: `${API_V1}/household/children`,
  tags: ["Household"],
  summary: "Your child profiles",
  description:
    "Session only, a managing adult's (06 §9.9). Oldest first. Kept with `CHILD_PROFILES` off for an adult who manages child profiles (06 §9.1).",
  responses: {
    200: {
      description: "Your child profiles.",
      content: { "application/json": { schema: ChildListSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      403: "`CHILD_NOT_ALLOWED` (a child profile's session) or `SUSPENDED`.",
      404: "`CHILD_PROFILES` is off and you manage no child profile: the `404` of an unregistered path (06 §9.1).",
    }),
  },
});

export const createChildRoute = createRoute({
  operationId: "createChild",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/household/children`,
  tags: ["Household"],
  summary: "Add a child profile",
  description:
    "Session only, an **adult** action (06 §9.2, §9.3) with the `child_create` step-up. At most `LIMIT_CHILDREN_PER_ADULT` (6) live child profiles, and `LIMIT_CHILD_NAMES_30D` (6) child names (creations and renames) per 30 days; the counts and the insert are one guarded statement. Writes `child_created`.",
  request: {
    body: { required: true, content: { "application/json": { schema: CreateChildBodySchema } } },
  },
  responses: {
    201: {
      description: "Created, already onboarded.",
      content: { "application/json": { schema: CreatedChildSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      ...BODY_ERRORS,
      400: "A display name breaking the rules, `consent` not `true`, a wrong, expired or other-purpose `stepUpCode` (`INVALID_CODE`), or an invalid request (`BAD_REQUEST`).",
      403: `\`BAD_ORIGIN\`, \`CHILD_NOT_ALLOWED\`, \`SUSPENDED\`, ${ADULT_GATES}.`,
      404: "`CHILD_PROFILES` is off: the `404` of an unregistered path (06 §9.1).",
      409: "Already `LIMIT_CHILDREN_PER_ADULT` live child profiles (`TOO_MANY_CHILDREN`).",
      429: "Too many writes, child names in 30 days, or step-up code attempts (`RATE_LIMITED`).",
    }),
  },
});

export const updateChildRoute = createRoute({
  operationId: "updateChild",
  "x-scope": "session",
  security: SESSION,
  method: "patch",
  path: `${API_V1}/household/children/{id}`,
  tags: ["Household"],
  summary: "Rename a child profile, change its settings or renew its consent",
  description:
    "Session only. The strictest gate among the fields sent (06 §9.2): `consent: true` is **adult** (purpose `household`; the consent gate itself doesn't apply to it); `displayName`, `settings.theme` and `settings.notifications: true` need an onboarded account; `settings.notifications: false` (which deletes the child's push subscriptions) needs nothing more. A rename counts toward the child-name budget. `:id` is resolved against your own household before any gate.",
  request: {
    params: ChildParams,
    body: { required: true, content: { "application/json": { schema: UpdateChildBodySchema } } },
  },
  responses: {
    200: {
      description: "The child profile, as listed.",
      content: { "application/json": { schema: ChildSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      ...BODY_ERRORS,
      400: "A display name breaking the rules, a wrong, expired or other-purpose `stepUpCode` (`INVALID_CODE`), or an invalid request (`BAD_REQUEST`).",
      403: `\`BAD_ORIGIN\`, \`CHILD_NOT_ALLOWED\`, \`SUSPENDED\`, ${ADULT_GATES}.`,
      404: NOT_FOUND,
      429: "Too many writes, child names in 30 days, or step-up code attempts (`RATE_LIMITED`).",
    }),
  },
});

export const deleteChildRoute = createRoute({
  operationId: "deleteChild",
  "x-scope": "session",
  security: SESSION,
  method: "delete",
  path: `${API_V1}/household/children/{id}`,
  tags: ["Household"],
  summary: "Delete a child profile",
  description:
    'Session only, body-less, no step-up: removing is always allowed (06 §9.3). Runs account deletion for the child (04 §Account deletion): its seats resign, decline or leave and the lobbies it created are cancelled, so no game waits for it; its devices, blocks and settings go; games shared with others keep a "Deleted player". Writes `child_deleted` and emails you a notice that names no child. Kept with `CHILD_PROFILES` off for an adult who manages child profiles (06 §9.1).',
  request: { params: ChildParams },
  responses: {
    204: { description: "Deleted." },
    ...errors({
      ...COMMON_ERRORS,
      403: "`BAD_ORIGIN`, `CHILD_NOT_ALLOWED` or `SUSPENDED`.",
      404: NOT_FOUND,
      429: "Too many writes (`RATE_LIMITED`).",
    }),
  },
});

/** The body of `POST …/pairing-code`: only the step-up code, when one is needed. */
export const CreatePairingCodeBodySchema = z
  .object({ stepUpCode: StepUpCode.optional() })
  .strict()
  .openapi("CreatePairingCode");

export const PairingCodeSchema = z
  .object({
    code: z.string().openapi({
      description:
        "10 Crockford base32 characters, shown once (the app shows them as two groups of five). Typed on the child's device in `POST /api/v1/auth/pair`; never stored, logged or emailed (06 §9.4).",
      example: "K7Q2M9XH4P",
    }),
    expiresAt: z
      .number()
      .int()
      .openapi({ description: "ms since the epoch: 10 minutes after it was made." }),
  })
  .strict()
  .openapi("PairingCode");

export const createPairingCodeRoute = createRoute({
  operationId: "createPairingCode",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/household/children/{id}/pairing-code`,
  tags: ["Household"],
  summary: "Make a pairing code to sign a child profile in on a device",
  description:
    "Session only, an **adult** action (06 §9.2, §9.4) with the `child_pair` step-up, the household step-up window, or a sign-in in the last 15 minutes (inside either, a `stepUpCode` sent is neither checked nor used up). Valid for 10 minutes and single use; replaces the child's live code if there is one. At most `LIMIT_PAIRING_CODES_USER_DAY` (20) a day. Writes `child_pairing_code_created`. `:id` is resolved against your own household before any gate.",
  request: {
    params: ChildParams,
    body: {
      required: false,
      content: { "application/json": { schema: CreatePairingCodeBodySchema } },
    },
  },
  responses: {
    201: {
      description: "The code, shown once.",
      content: { "application/json": { schema: PairingCodeSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      ...BODY_ERRORS,
      400: "A wrong, expired or other-purpose `stepUpCode` (`INVALID_CODE`), or an invalid request (`BAD_REQUEST`).",
      403: `\`BAD_ORIGIN\`, \`CHILD_NOT_ALLOWED\`, \`SUSPENDED\`, ${ADULT_GATES}, \`CONSENT_REQUIRED\` (the child's consent was given to older wording).`,
      404: NOT_FOUND,
      429: "Too many writes, pairing codes today, or step-up code attempts (`RATE_LIMITED`).",
    }),
  },
});

/** One device signed in to a child profile: one of its live sessions (06 §9.9). */
export const ChildDeviceSchema = z
  .object({
    id: z.string(),
    createdAt: z.number().int().openapi({ description: "When it was signed in (ms)." }),
    lastSeenAt: z.number().int().openapi({ description: "Last used, to the hour (ms)." }),
    userAgent: z
      .string()
      .nullable()
      .openapi({ description: "The browser's user agent, truncated to 200 characters." }),
  })
  .strict()
  .openapi("ChildDevice");

export const ChildDeviceListSchema = z
  .object({ devices: z.array(ChildDeviceSchema) })
  .strict()
  .openapi("ChildDeviceList");

const KEPT_OFF =
  "Kept with `CHILD_PROFILES` off for an adult who manages child profiles (06 §9.1), so a lost device can be signed out meanwhile.";

export const listChildDevicesRoute = createRoute({
  operationId: "listChildDevices",
  "x-scope": "session",
  security: SESSION,
  method: "get",
  path: `${API_V1}/household/children/{id}/devices`,
  tags: ["Household"],
  summary: "The devices signed in to a child profile",
  description: `Session only, the managing adult's (06 §9.9): the child's live sessions, most recently used first (at most 3). ${KEPT_OFF}`,
  request: { params: ChildParams },
  responses: {
    200: {
      description: "The child's devices.",
      content: { "application/json": { schema: ChildDeviceListSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      403: "`CHILD_NOT_ALLOWED` (a child profile's session) or `SUSPENDED`.",
      404: NOT_FOUND,
    }),
  },
});

const ChildDeviceParams = z.object({ id: ChildId, sessionId: z.string().min(1).max(64) }).strict();

export const signOutChildDeviceRoute = createRoute({
  operationId: "signOutChildDevice",
  "x-scope": "session",
  security: SESSION,
  method: "delete",
  path: `${API_V1}/household/children/{id}/devices/{sessionId}`,
  tags: ["Household"],
  summary: "Sign one of a child profile's devices out",
  description: `Session only, body-less, no gate: restricting is always allowed (06 §9.2). Deletes that session with its push subscription (06 §4). Writes \`child_device_signed_out\`. ${KEPT_OFF}`,
  request: { params: ChildDeviceParams },
  responses: {
    204: { description: "Signed out." },
    ...errors({
      ...COMMON_ERRORS,
      403: "`BAD_ORIGIN`, `CHILD_NOT_ALLOWED` or `SUSPENDED`.",
      404: "Not one of your child profiles, or not one of its devices (`NOT_FOUND`); with `CHILD_PROFILES` off, also the `404` of an unregistered path (06 §9.1).",
      429: "Too many writes (`RATE_LIMITED`).",
    }),
  },
});

export const signOutChildDevicesRoute = createRoute({
  operationId: "signOutChildDevices",
  "x-scope": "session",
  security: SESSION,
  method: "delete",
  path: `${API_V1}/household/children/{id}/devices`,
  tags: ["Household"],
  summary: "Sign every device of a child profile out",
  description: `Session only, body-less, no gate (06 §9.2). Deletes every session of the child with its push subscriptions (06 §4), and its live pairing code if it has one (06 §9.9). Writes one \`child_device_signed_out\`. ${KEPT_OFF}`,
  request: { params: ChildParams },
  responses: {
    204: { description: "Signed out everywhere." },
    ...errors({
      ...COMMON_ERRORS,
      403: "`BAD_ORIGIN`, `CHILD_NOT_ALLOWED` or `SUSPENDED`.",
      404: NOT_FOUND,
      429: "Too many writes (`RATE_LIMITED`).",
    }),
  },
});

// A child's games (06 §9.9, alpha A36) ---------------------------------------------------------

const ChildGameParams = z.object({ id: ChildId, gameId: z.string().min(1).max(64) }).strict();

/** One player of a child's game, exactly as the child's own envelope shows them (05). */
const ChildGamePlayerSchema = z
  .object({
    userId: z.string().optional().openapi({
      description: "Present wherever the child's own envelope has the player's user id.",
    }),
    displayName: z.string().nullable().openapi({
      description: "As the child's envelope shows it: null where the child sees no name.",
    }),
    seat: z.number().int().nullable().openapi({
      description: "The seat, once the game has started: what the summary's player names refer to.",
    }),
    state: gameEnvelopeSchema.shape.players.element.shape.state,
  })
  .strict();

/** One of a child's games as the managing adult sees it: never more than the public summary. */
export const ChildGameSchema = z
  .object({
    id: z.string(),
    gameType: z.string(),
    status: gameEnvelopeSchema.shape.status,
    endReason: z.string().nullable(),
    players: z.array(ChildGamePlayerSchema),
    summary: z.object({ headline: textSchema }).strict().openapi({
      description:
        "The public summary (`summary(state, null)`, or the stored public final summary), never the child's seat view or summary (04 invariant 4); the framework's line for a lobby.",
    }),
    createdAt: z.number().int(),
    lastActionAt: z.number().int(),
  })
  .strict()
  .openapi("ChildGame");

export const ChildGameListSchema = z
  .object({ games: z.array(ChildGameSchema), nextCursor: z.string().nullable() })
  .strict()
  .openapi("ChildGameList");

export const listChildGamesRoute = createRoute({
  operationId: "listChildGames",
  "x-scope": "session",
  security: SESSION,
  method: "get",
  path: `${API_V1}/household/children/{id}/games`,
  tags: ["Household"],
  summary: "A child profile's games",
  description: `Session only, the managing adult's, no gate (06 §9.9): the child's games as \`GET /api/v1/games\` selects them for the child (lobby, active, finished from the last 90 days, ended from the last 7), newest activity first, 50 a page. The players are exactly as the child's own envelope shows them; the summary is the public one. Nothing new is recorded to build it. ${KEPT_OFF}`,
  request: {
    params: ChildParams,
    query: z.object({ cursor: z.string().max(200).optional() }).strict(),
  },
  responses: {
    200: {
      description: "The child's games.",
      content: { "application/json": { schema: ChildGameListSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      403: "`CHILD_NOT_ALLOWED` (a child profile's session) or `SUSPENDED`.",
      404: NOT_FOUND,
    }),
  },
});

export const leaveChildGameRoute = createRoute({
  operationId: "leaveChildGame",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/household/children/{id}/games/{gameId}/leave`,
  tags: ["Household"],
  summary: "Take a child profile out of a game",
  description: `Session only, the managing adult's, no gate: restricting is always allowed (06 §9.2, §9.9). The child's own transition: a lobby decline or leave, Cancel for a lobby the child created, a decline before its first action, or a resign, whichever 02 §4 allows. The server reads the game's current version and retries a lost race up to 3 times. ${KEPT_OFF}`,
  request: {
    params: ChildGameParams,
    body: { required: true, content: { "application/json": { schema: EmptyObjectSchema } } },
  },
  responses: {
    204: { description: "Taken out (the adult isn't a member, so nothing is shown)." },
    ...errors({
      ...COMMON_ERRORS,
      ...BODY_ERRORS,
      403: "`BAD_ORIGIN`, `CHILD_NOT_ALLOWED` or `SUSPENDED`.",
      404: "Not one of your child profiles, or the child holds no row in that game (`NOT_FOUND`); with `CHILD_PROFILES` off, also the `404` of an unregistered path (06 §9.1).",
      409: "`WRONG_STATUS` (nothing to take the child out of, e.g. a finished game), `STALE_GAME` (every retry lost a race) or `GAME_UNAVAILABLE`.",
      429: "Too many writes (`RATE_LIMITED`).",
    }),
  },
});

// Who a viewer may pick in a game with a child (06 §9.6) ---------------------------------------

export const HouseholdPlayersSchema = z
  .object({
    players: z.array(
      z
        .object({
          userId: z.string(),
          displayName: z.string(),
          adultName: z.string().optional().openapi({
            description:
              "Present exactly for a child profile: its managing adult's display name, so two children of the same name can be told apart.",
          }),
        })
        .strict(),
    ),
  })
  .strict()
  .openapi("HouseholdPlayers");

export const householdPlayersRoute = createRoute({
  operationId: "listHouseholdPlayers",
  "x-scope": "session",
  security: SESSION,
  method: "get",
  path: `${API_V1}/players/household`,
  tags: ["Household"],
  summary: "Who you may pick in a game with a child",
  description:
    "Session only; a child profile may call it (06 §9.5). The people the viewer may pick by 06 §9.6 that past opponents don't already cover, each one who can be picked (an adult onboarded, not suspended or being deleted; a child not suspended, being deleted or paused): for an adult, their own child profiles; for a child, its managing adult and the adult's other children. Household links (alpha A35) add the linked households' entries. `404` with `CHILD_PROFILES` off, like an unregistered path (06 §9.1).",
  responses: {
    200: {
      description: "The people you may pick.",
      content: { "application/json": { schema: HouseholdPlayersSchema } },
    },
    ...errors({
      ...COMMON_ERRORS,
      403: "`ONBOARDING_REQUIRED` (onboarding incomplete or re-prompted; a paused child) or `SUSPENDED`.",
      404: "`CHILD_PROFILES` is off: the `404` of an unregistered path (06 §9.1).",
    }),
  },
});
