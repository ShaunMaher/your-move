import { createRoute, z } from "@hono/zod-openapi";

import { errorContent } from "./error-responses.js";

/** Every public endpoint lives under this prefix (docs/spec/05-api.md §Versioning). */
export const API_V1 = "/api/v1";

export const HealthResponseSchema = z
  .object({ ok: z.literal(true) })
  .strict()
  .openapi("HealthResponse");

/** `GET /api/v1/health` (public): `200 { ok: true }`, no version or config details (05). */
export const healthRoute = createRoute({
  operationId: "getHealth",
  "x-scope": "public",
  method: "get",
  path: `${API_V1}/health`,
  tags: ["Health"],
  summary: "Liveness check",
  description:
    "Public. Answers `{ ok: true }` while the server is up. Also served unversioned at `/api/health` for load balancers and container health checks.",
  responses: {
    200: {
      description: "The server is up.",
      content: { "application/json": { schema: HealthResponseSchema } },
    },
    500: { description: "Unexpected error.", content: errorContent },
  },
});

export const ClientConfigSchema = z
  .object({
    appName: z.string().openapi({ description: "Display name of this instance (APP_NAME)." }),
    appShortName: z
      .string()
      .openapi({ description: "Home-screen label of this instance (APP_SHORT_NAME)." }),
    operatorContact: z.string().openapi({ description: "How to reach the instance operator." }),
    minAge: z.number().int().openapi({ description: "Minimum age confirmed at onboarding." }),
    privacyRetention: z.string().optional().openapi({
      description:
        "The operator's statement of how long logs, backups and the email provider's copies of sent messages are kept (PRIVACY_RETENTION), for the privacy page; absent when not set.",
    }),
    sourceUrl: z.string().optional().openapi({
      description:
        "Where the instance's source code lives: an absolute https URL (SOURCE_URL); absent when not set.",
    }),
    vapidPublicKey: z
      .string()
      .optional()
      .openapi({ description: "Web Push application server key, when push is configured." }),
    turnstileSiteKey: z
      .string()
      .optional()
      .openapi({ description: "Turnstile site key, when Turnstile is enabled." }),
    uploadsEnabled: z
      .boolean()
      .openapi({ description: "Whether players may upload word lists (DICTIONARY_UPLOADS)." }),
    games: z
      .array(
        z
          .object({
            type: z.string().openapi({ description: "The game type's id." }),
            name: z.string().openapi({ description: "Neutral display name from the manifest." }),
            description: z
              .string()
              .openapi({ description: "One-line description from the manifest." }),
          })
          .strict(),
      )
      .openapi({
        description:
          "The enabled game types, in installation order, for the signed-out landing page; the full catalog needs a session.",
      }),
    childProfiles: z
      .object({
        adultAge: z.number().int().openapi({
          description: "The age an account confirms before it manages child profiles (ADULT_AGE).",
        }),
      })
      .strict()
      .optional()
      .openapi({
        description:
          "Present only while the instance offers child profiles and household links (CHILD_PROFILES, 06 §9).",
      }),
  })
  .strict()
  .openapi("ClientConfig");

/** `GET /api/v1/config` (public): non-sensitive instance configuration (05 §Catalog, config, health). */
export const configRoute = createRoute({
  operationId: "getConfig",
  "x-scope": "public",
  method: "get",
  path: `${API_V1}/config`,
  tags: ["Config"],
  summary: "Instance configuration for clients",
  description: "Public. Non-sensitive values only.",
  responses: {
    200: {
      description: "The instance's client configuration.",
      content: { "application/json": { schema: ClientConfigSchema } },
    },
    500: { description: "Unexpected error.", content: errorContent },
  },
});
