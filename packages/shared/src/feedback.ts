/**
 * The feedback endpoint (docs/spec/05-api.md §Feedback, alpha A28): a signed-in person reports a
 * problem or suggests an idea for the operator. Session only; nothing reads it back.
 */
import { createRoute, z } from "@hono/zod-openapi";

import { errors } from "./error-responses.js";
import { API_V1 } from "./routes.js";

/** The most `text` may hold, in UTF-16 code units (what a `textarea`'s `maxlength` counts). */
const FEEDBACK_TEXT_MAX = 2000;

/** Any character but a control character, or a tab or line feed (05 §Feedback). */
const FEEDBACK_TEXT = /^(?:[^\p{Cc}]|[\t\n])*$/u;

/**
 * A route pattern, never a URL (05 §Feedback): `/`, or one to four lowercase segments, each
 * optionally a `:param`. No digit, capital, `.`, `%`, `?`, `#` or `@` can appear, so no id,
 * address, query or join-link token fits.
 */
const FEEDBACK_SCREEN = /^\/$|^(?:\/:?[a-z][a-z-]{0,23}){1,4}$/u;

/** A client's build identifier (05 §Feedback). */
const FEEDBACK_APP_VERSION = /^[A-Za-z0-9._+-]{1,32}$/u;

/** `POST /api/v1/feedback`. */
export const FeedbackBodySchema = z
  .object({
    kind: z.enum(["bug", "idea"]).openapi({
      description: "`bug`: something isn't working; `idea`: a suggestion.",
    }),
    text: z.string().trim().min(1).max(FEEDBACK_TEXT_MAX).regex(FEEDBACK_TEXT).openapi({
      description:
        "What the person wrote: trimmed, then 1–2,000 characters (UTF-16 code units), with no control character other than tab and line feed.",
    }),
    screen: z.string().max(64).regex(FEEDBACK_SCREEN).optional().openapi({
      description:
        "The app's route pattern the person came from, such as `/g/:id`; never a URL, id, query or token.",
      example: "/g/:id",
    }),
    appVersion: z.string().regex(FEEDBACK_APP_VERSION).optional().openapi({
      description: "The client's build identifier: 1–32 of letters, digits, `.`, `_`, `+`, `-`.",
    }),
  })
  .strict()
  .openapi("FeedbackRequest");

export const FeedbackCreatedSchema = z
  .object({ id: z.string() })
  .strict()
  .openapi("FeedbackCreated");

export const sendFeedbackRoute = createRoute({
  operationId: "sendFeedback",
  "x-scope": "session",
  security: [{ sessionCookie: [] }],
  method: "post",
  path: `${API_V1}/feedback`,
  tags: ["Feedback"],
  summary: "Report a problem or suggest an idea",
  description:
    "Session only, onboarded accounts. Stores the feedback with the time, your account and your browser's user agent, for the instance's operator; no route returns it. Counts toward the per-user write limit and the feedback limits.",
  request: {
    body: { required: true, content: { "application/json": { schema: FeedbackBodySchema } } },
  },
  responses: {
    201: {
      description: "Stored.",
      content: { "application/json": { schema: FeedbackCreatedSchema } },
    },
    ...errors({
      400: "Invalid request (`BAD_REQUEST`): an unknown kind, an empty or over-long text, a control character, or a screen that isn't a route pattern.",
      401: "No valid session (`UNAUTHENTICATED`).",
      403: "`BAD_ORIGIN` (cookie request without this instance's `Origin`), `ONBOARDING_REQUIRED` (onboarding incomplete, or a re-prompt after a `MIN_AGE` rise, 06 §5) or `SUSPENDED`, or `CHILD_NOT_ALLOWED` (a child profile's session, where the route table's Child column refuses the route, 05 §Token scopes).",
      413: "Body over 16 kB (`TOO_LARGE`).",
      415: "A body that isn't `application/json` (`UNSUPPORTED_MEDIA_TYPE`).",
      429: "Too much feedback, or too many writes (`RATE_LIMITED`); nothing is stored.",
      500: "Unexpected error.",
    }),
  },
});
