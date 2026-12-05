/**
 * Sign-in and account endpoints (docs/spec/05-api.md §Auth & account, 06 §3–§5, §7). One schema
 * per endpoint; each operation's `x-scope` says which credential may call it (05 §Token scopes).
 */
import { createRoute, z } from "@hono/zod-openapi";

import { errors } from "./error-responses.js";
import { API_V1 } from "./routes.js";

/**
 * The lowest `ADULT_AGE` an operator may set (09 §1, 06 §9.2): 18 until the legal review of Q20a
 * decides otherwise.
 */
export const ADULT_AGE_FLOOR = 18;

/** Routes that need the session cookie (the `sessionCookie` scheme the server registers). */
const SESSION = [{ sessionCookie: [] }];

/** The session cookie's security scheme (06 §4), registered once by the server. */
export const SESSION_COOKIE_SCHEME = {
  type: "apiKey",
  in: "cookie",
  name: "__Host-sid",
  description:
    "The session cookie set by `POST /api/v1/auth/otp/verify` (`sid` in local-dev mode, 06 §4).",
} as const;

const REQUEST_ERRORS = {
  400: "Invalid request (`BAD_REQUEST`).",
  413: "Body over 16 kB (`TOO_LARGE`).",
  415: "A body that isn't `application/json` (`UNSUPPORTED_MEDIA_TYPE`).",
  500: "Unexpected error.",
} as const;

const SESSION_ERRORS = {
  ...REQUEST_ERRORS,
  401: "No valid session (`UNAUTHENTICATED`).",
  403: "`BAD_ORIGIN` (cookie request without this instance's `Origin`), or `SUSPENDED`, or `CHILD_NOT_ALLOWED` (a child profile's session, where the route table's Child column refuses the route, 05 §Token scopes).",
} as const;

const EmailInput = z.string().max(320).openapi({
  description: "The address to sign in with. Normalised by the server.",
  example: "sam@example.org",
});

const CodeInput = z.string().max(32).openapi({
  description: "The 8-digit code from the email; spaces and dashes are ignored.",
  example: "1234 5678",
});

/** An empty JSON object, for endpoints that take no input (05 §Conventions). */
export const EmptyObjectSchema = z.object({}).strict().openapi("EmptyObject");

const jsonBody = <T extends z.ZodType>(schema: T, required = true) => ({
  required,
  content: { "application/json": { schema } },
});

const EmailNudgesSetting = z.boolean().openapi({
  description:
    'Email me "It\'s your turn" after a game has waited 24 hours for me, at most once a day per game (03 §7). Off by default.',
});

const ThemeSetting = z.enum(["system", "light", "dark"]).openapi({
  description:
    'Colour theme: "system" follows the device, "light" and "dark" override it (07 §5). "system" by default.',
});

export const UserSettingsSchema = z
  .object({
    whoCanAddMe: z
      .enum(["pastOpponents", "nobody"])
      .openapi({ description: "Who can add me to games (06 §6.2)." }),
    emailNudges: EmailNudgesSetting,
    theme: ThemeSetting,
    notifications: z.boolean().optional().openapi({
      description:
        "A child profile's own session only: whether its managing adult lets its devices receive push notifications (06 §9.10).",
    }),
  })
  .openapi("UserSettings");

/** The settings `PATCH /api/v1/me` changes: each key optional, only the keys given change. */
const UserSettingsPatchSchema = z
  .object({ emailNudges: EmailNudgesSetting.optional(), theme: ThemeSetting.optional() })
  .strict()
  .openapi("UserSettingsPatch");

/** `GET /api/v1/me` and the `user` of a successful verify (05 §Auth & account). */
export const MeSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["human", "agent", "child"]).openapi({
      description:
        "`agent` for an AI account (02 §9.2), `child` for a child profile's own session (06 §9).",
    }),
    email: z
      .string()
      .nullable()
      .openapi({ description: "Null for an AI account and a child profile." }),
    displayName: z.string().nullable().openapi({ description: "Null until onboarding." }),
    settings: UserSettingsSchema,
    ageAttested: z
      .boolean()
      .openapi({ description: "Whether the age confirmation for the current MIN_AGE is given." }),
    needsOnboarding: z.boolean().openapi({
      description:
        "True until onboarding is complete, and again after a `MIN_AGE` rise until the age is confirmed again (06 §5); gated endpoints answer 403 until then.",
    }),
    isAdmin: z
      .boolean()
      .openapi({ description: "Lets the client show admin links; grants nothing." }),
    adultAttested: z.boolean().optional().openapi({
      description:
        "Sent only while the instance offers child profiles (`childProfiles` in `GET /api/v1/config`): whether the account's adult confirmation covers the current `adultAge` (06 §9.2).",
    }),
    adultName: z.string().nullable().optional().openapi({
      description: "A child profile's own session only: its managing adult's display name (06 §9).",
    }),
    managesChildren: z.literal(true).optional().openapi({
      description:
        "Present only when true, whatever the instance's setting: the account manages a child profile, so the client shows Settings › Household (06 §9.1).",
    }),
  })
  .strict()
  .openapi("Me");

export type Me = z.infer<typeof MeSchema>;

export const OtpRequestBodySchema = z.object({ email: EmailInput }).strict().openapi("OtpRequest");

export const otpRequestRoute = createRoute({
  operationId: "requestOtp",
  "x-scope": "public",
  method: "post",
  path: `${API_V1}/auth/otp/request`,
  tags: ["Auth"],
  summary: "Email a sign-in code",
  description:
    "Public. Always `202 {}`, whether or not the address has an account, is rate-limited or suspended (06 §3). Only a rate-limited client IP is reported (`429`).",
  request: { body: jsonBody(OtpRequestBodySchema) },
  responses: {
    202: {
      description: "Accepted; a code is emailed if the address may receive one.",
      content: { "application/json": { schema: EmptyObjectSchema } },
    },
    ...errors({
      ...REQUEST_ERRORS,
      400: "Invalid request or address (`BAD_REQUEST`), or a client IP is required but missing.",
      403: "`BAD_ORIGIN`.",
      429: "This client IP has made too many requests (`RATE_LIMITED`).",
    }),
  },
});

export const OtpVerifyBodySchema = z
  .object({ email: EmailInput, code: CodeInput })
  .strict()
  .openapi("OtpVerify");

export const OtpVerifyResponseSchema = z
  .object({ user: MeSchema, needsOnboarding: z.boolean() })
  .strict()
  .openapi("OtpVerifyResponse");

export const otpVerifyRoute = createRoute({
  operationId: "verifyOtp",
  "x-scope": "public",
  method: "post",
  path: `${API_V1}/auth/otp/verify`,
  tags: ["Auth"],
  summary: "Sign in with an emailed code",
  description:
    "Public. On success, creates the account if new, sets the session cookie and answers the user. A wrong, expired, consumed or unknown code is `400 INVALID_CODE`, indistinguishably (06 §3).",
  request: { body: jsonBody(OtpVerifyBodySchema) },
  responses: {
    200: {
      description: "Signed in; the response sets the session cookie.",
      headers: z.object({
        "Set-Cookie": z.string().openapi({
          description:
            "`__Host-sid=…; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000` (`sid` without `Secure` in local-dev mode, 06 §4).",
        }),
      }),
      content: { "application/json": { schema: OtpVerifyResponseSchema } },
    },
    ...errors({
      ...REQUEST_ERRORS,
      400: "`INVALID_CODE` or `BAD_REQUEST`.",
      403: "`BAD_ORIGIN`.",
      429: "Too many attempts for this address or client IP (`RATE_LIMITED`).",
    }),
  },
});

/**
 * A pairing code as typed (06 §9.4): 10 Crockford base32 characters once spaces and dashes are
 * gone, case-insensitive. The server reads `O` as `0` and `I`, `L` as `1`; anything else is
 * `400 BAD_REQUEST`.
 */
const PairingCodeInput = z.string().max(32).openapi({
  description:
    "The 10-character pairing code the managing adult made (06 §9.4), typed on the child's device: case-insensitive, spaces and dashes ignored, `O` read as `0` and `I`, `L` as `1`.",
  example: "K7Q2M-9XH4P",
});

export const PairBodySchema = z.object({ code: PairingCodeInput }).strict().openapi("Pair");

export const PairResponseSchema = z
  .object({
    user: z
      .object({
        id: z.string(),
        kind: z.literal("child"),
        displayName: z.string(),
      })
      .strict(),
    needsOnboarding: z.boolean().openapi({
      description:
        "As `POST /api/v1/auth/otp/verify`'s: false here, since a paused child can't be signed in.",
    }),
  })
  .strict()
  .openapi("PairResponse");

export const pairRoute = createRoute({
  operationId: "pair",
  "x-scope": "public",
  method: "post",
  path: `${API_V1}/auth/pair`,
  tags: ["Auth"],
  summary: "Sign a child profile in with a pairing code",
  description:
    "Public; only while the instance offers child profiles (`404` otherwise, 06 §9.1). Redeems a pairing code its managing adult made (06 §9.4) and sets a child session's cookie (30 days since last use, 180 days at most). Any session the request carried is ended first, whoever's it was. The managing adult is emailed a notice that names no child. A wrong, expired or used code, or a child that can't be signed in now, is `400 INVALID_CODE`, indistinguishably. A request carrying an `Authorization` header is refused.",
  request: { body: jsonBody(PairBodySchema) },
  responses: {
    200: {
      description: "Signed in as the child; the response sets the session cookie.",
      headers: z.object({
        "Set-Cookie": z.string().openapi({
          description:
            "`__Host-sid=…; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=15552000` (`sid` without `Secure` in local-dev mode, 06 §4, §9.4).",
        }),
      }),
      content: { "application/json": { schema: PairResponseSchema } },
    },
    ...errors({
      ...REQUEST_ERRORS,
      400: "`INVALID_CODE`, or `BAD_REQUEST` (a malformed code, a request with an `Authorization` header, or a client IP required but missing).",
      403: "`BAD_ORIGIN`.",
      404: "`CHILD_PROFILES` is off: the `404` of an unregistered path (06 §9.1).",
      429: "This client IP has tried too many codes (`RATE_LIMITED`).",
    }),
  },
});

export const logoutRoute = createRoute({
  operationId: "logout",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/auth/logout`,
  tags: ["Auth"],
  summary: "Sign out this session",
  description: "Session only. Deletes this session and clears the cookie.",
  request: { body: jsonBody(EmptyObjectSchema, false) },
  responses: {
    204: { description: "Signed out." },
    ...errors(SESSION_ERRORS),
  },
});

export const LogoutAllBodySchema = z
  .object({
    revokeTokens: z.boolean().optional().openapi({
      description: "Also revoke every API token of the user and their AI accounts (06 §4).",
    }),
    signOutChildren: z.boolean().optional().openapi({
      description:
        "Also delete every session and live pairing code of the child profiles you manage, writing `child_device_signed_out` (06 §9.9), whatever `CHILD_PROFILES` says. Nothing for an account that manages none.",
    }),
  })
  .strict()
  .openapi("LogoutAll");

export const logoutAllRoute = createRoute({
  operationId: "logoutAll",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/auth/logout-all`,
  tags: ["Auth"],
  summary: "Sign out everywhere",
  description:
    "Session only. Deletes every session of the user and clears the cookie; with `revokeTokens` also revokes their API tokens, and with `signOutChildren` also signs out every device of the child profiles they manage and deletes their live pairing codes (06 §4, §9.9).",
  request: { body: jsonBody(LogoutAllBodySchema, false) },
  responses: {
    204: { description: "Signed out everywhere." },
    ...errors(SESSION_ERRORS),
  },
});

export const getMeRoute = createRoute({
  operationId: "getMe",
  "x-scope": "read",
  security: SESSION,
  method: "get",
  path: `${API_V1}/me`,
  tags: ["Account"],
  summary: "The signed-in user",
  responses: {
    200: { description: "The user.", content: { "application/json": { schema: MeSchema } } },
    ...errors({
      400: "A session cookie and a bearer token together (`BAD_REQUEST`).",
      401: SESSION_ERRORS[401],
      403: "`SUSPENDED`, or `CHILD_NOT_ALLOWED` (a child profile's session, where the route table's Child column refuses the route, 05 §Token scopes).",
      500: "Unexpected error.",
    }),
  },
});

export const PatchMeBodySchema = z
  .object({
    displayName: z.string().max(256).optional().openapi({
      description:
        "1–24 characters; no links, addresses, long digit runs or reserved words (06 §5.1). Onboarding completes once both this and `ageAttested` are given, in one request or two (06 §5); after that, a change is a rename.",
    }),
    settings: UserSettingsPatchSchema.optional(),
    ageAttested: z.literal(true).optional().openapi({
      description:
        "The user confirms they are at least `minAge` (`GET /api/v1/config`): records the time and the `MIN_AGE` in force, or changes nothing while the current `MIN_AGE` is already confirmed (06 §5). Onboarding completes once both this and a display name are given, in one request or two; a user re-prompted after a `MIN_AGE` rise sends it alone.",
    }),
    adultAttested: z.literal(true).optional().openapi({
      description:
        "Only while the instance offers child profiles (`childProfiles` in `GET /api/v1/config`; `400` otherwise), by an onboarded account: the user confirms they are at least `adultAge`. Records the time and the `ADULT_AGE` in force, or changes nothing while it is already confirmed (06 §9.2).",
    }),
  })
  .strict()
  .openapi("PatchMe");

export const patchMeRoute = createRoute({
  operationId: "updateMe",
  "x-scope": "session",
  security: SESSION,
  method: "patch",
  path: `${API_V1}/me`,
  tags: ["Account"],
  summary: "Change the display name or settings; confirm the age; completes onboarding",
  description:
    "Session only. The request that leaves both a display name and the age confirmation for the current `MIN_AGE` done completes onboarding (06 §5); they may come together or apart. After onboarding, at most 3 name changes per 30 days (`429`). `settings` changes only the keys given. A child profile may send only `settings.theme` (06 §9.5).",
  request: { body: jsonBody(PatchMeBodySchema) },
  responses: {
    200: {
      description: "The updated user.",
      content: { "application/json": { schema: MeSchema } },
    },
    ...errors({
      ...SESSION_ERRORS,
      400: "A display name breaking the rules, `adultAttested` while the instance offers no child profiles, or an invalid request (`BAD_REQUEST`).",
      403: "`BAD_ORIGIN`, `SUSPENDED`, `ONBOARDING_REQUIRED` for `emailNudges: true` or `adultAttested` while onboarding isn't done (as this request leaves it, 06 §5), or `CHILD_NOT_ALLOWED` for anything but `settings.theme` from a child profile (06 §9.5).",
      429: "Too many writes or display-name changes (`RATE_LIMITED`).",
    }),
  },
});

export const underAgeRoute = createRoute({
  operationId: "underAgeExit",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/me/under-age`,
  tags: ["Account"],
  summary: "Say the user is under the minimum age",
  description:
    "Session only, and only while `needsOnboarding` is true (06 §5). An account that never completed onboarding is deleted at once with its sessions, with no step-up code; invite emails to its address stop and its pending email seats are never delivered. An onboarded account re-prompted after a `MIN_AGE` rise is only signed out of this session; nothing is deleted. Either way the cookie is cleared.",
  request: { body: jsonBody(EmptyObjectSchema, false) },
  responses: {
    204: { description: "Done; this session has ended." },
    ...errors({
      ...SESSION_ERRORS,
      409: "Onboarding is complete for the current `MIN_AGE` (`WRONG_STATUS`).",
      429: "Too many writes (`RATE_LIMITED`).",
    }),
  },
});

export const deleteOtpRoute = createRoute({
  operationId: "requestDeleteAccountCode",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/me/delete/otp`,
  tags: ["Account"],
  summary: "Email a code to delete the account",
  description: "Session only. Emails a `delete_account` step-up code (06 §7).",
  request: { body: jsonBody(EmptyObjectSchema, false) },
  responses: {
    202: {
      description: "Accepted; the code is emailed.",
      content: { "application/json": { schema: EmptyObjectSchema } },
    },
    ...errors({ ...SESSION_ERRORS, 429: "Too many step-up codes (`RATE_LIMITED`)." }),
  },
});

export const DeleteMeBodySchema = z.object({ code: CodeInput }).strict().openapi("DeleteMe");

export const deleteMeRoute = createRoute({
  operationId: "deleteMe",
  "x-scope": "session",
  security: SESSION,
  method: "delete",
  path: `${API_V1}/me`,
  tags: ["Account"],
  summary: "Delete the account",
  description:
    "Session only, with a fresh `delete_account` code (06 §7). Immediate and irreversible; clears the cookie and emails a confirmation.",
  request: { body: jsonBody(DeleteMeBodySchema) },
  responses: {
    204: { description: "The account is deleted." },
    ...errors({
      ...SESSION_ERRORS,
      400: "`INVALID_CODE` or `BAD_REQUEST`.",
      429: "Too many attempts (`RATE_LIMITED`).",
    }),
  },
});

/**
 * The step-up purposes `POST /api/v1/me/step-up/otp` emails a code for (06 §7, §9.2). Alpha A33
 * builds the child-profile ones; the API-token purposes (`token_create`, `token_admin`) join at M3.
 */
export const StepUpOtpBodySchema = z
  .object({
    purpose: z.enum(["child_create", "household", "child_pair"]).openapi({
      description:
        "`child_create`: adding a child profile. `household`: changing who your children can play with (link requests, letting a child through a link, an unblock for a child), and renewing a child's consent. `child_pair`: making a pairing code. Only while the instance offers child profiles (`childProfiles` in `GET /api/v1/config`; `400` otherwise) and for an adult-confirmed account (06 §9.2).",
    }),
  })
  .strict()
  .openapi("StepUpOtp");

export const stepUpOtpRoute = createRoute({
  operationId: "requestStepUpCode",
  "x-scope": "session",
  security: SESSION,
  method: "post",
  path: `${API_V1}/me/step-up/otp`,
  tags: ["Account"],
  summary: "Email a step-up code for one action",
  description:
    "Session only. Emails a code for that purpose, with a template naming the action (06 §7); the action it is then sent with (`stepUpCode`) verifies it, and a household purpose's code also opens the session's 10-minute household step-up window (06 §9.2). Counts toward the step-up limits (5 an hour, 10 a day) and the instance-wide OTP email caps: over those caps the answer is the same `202` and no email is sent.",
  request: { body: jsonBody(StepUpOtpBodySchema) },
  responses: {
    202: {
      description: "Accepted; the code is emailed.",
      content: { "application/json": { schema: EmptyObjectSchema } },
    },
    ...errors({
      ...SESSION_ERRORS,
      400: "A purpose this instance doesn't offer (the child-profile purposes with `CHILD_PROFILES` off), or an invalid request (`BAD_REQUEST`).",
      403: "`BAD_ORIGIN`, `SUSPENDED`, `CHILD_NOT_ALLOWED` (a child profile's session), or `ADULT_CONFIRMATION_REQUIRED` (no adult confirmation for the current `adultAge`, 06 §9.2).",
      429: "Too many step-up codes (`RATE_LIMITED`).",
    }),
  },
});
