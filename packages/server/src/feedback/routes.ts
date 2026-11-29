/**
 * The feedback endpoint (docs/spec/05-api.md §Feedback, 08 T32; alpha A28): a signed-in,
 * onboarded person reports a problem or suggests an idea. Session only. The server adds the time,
 * the account and the browser's user agent; nothing reads it back but the operator's export
 * (09 §1.2). Its text is never logged (09 §5).
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { sendFeedbackRoute } from "@your-move/shared";

import { needsOnboarding } from "../accounts/onboarding.js";
import { checkLimits } from "../auth/limits.js";
import { requireSession } from "../auth/require-session.js";
import { ApiError } from "../http/api-error.js";
import type { AppEnv, Platform } from "../platform.js";

/** How much of the `User-Agent` header is kept (04 `feedback.user_agent`). */
const USER_AGENT_MAX = 256;

export function registerFeedbackRoutes(app: OpenAPIHono<AppEnv>, platform: Platform): void {
  const { repos, config } = platform;

  // Registered before the handler, so it runs first.
  app.use(sendFeedbackRoute.path, requireSession(platform));

  app.openapi(sendFeedbackRoute, async (c) => {
    const { user } = c.get("session");
    // A gated endpoint (06 §5): someone not yet onboarded, or re-prompted, writes to the operator
    // through the privacy page's contact instead.
    if (needsOnboarding(user, config.minAge)) throw ApiError.of("ONBOARDING_REQUIRED");
    const now = platform.now().getTime();
    // The write limit and both feedback limits in one batch (08 §4); over any, nothing is stored.
    const results = await checkLimits(repos, config, now, [
      { name: "WRITES_USER_MINUTE", key: user.id, amount: 1 },
      { name: "FEEDBACK_USER_HOUR", key: user.id, amount: 1 },
      { name: "FEEDBACK_USER_DAY", key: user.id, amount: 1 },
    ]);
    if (results.some((result) => result.exceeded)) throw ApiError.of("RATE_LIMITED");
    const body = c.req.valid("json");
    const userAgent = c.req.header("User-Agent")?.slice(0, USER_AGENT_MAX) ?? "";
    const id = crypto.randomUUID();
    const stored = await repos.feedback.add({
      id,
      userId: user.id,
      kind: body.kind,
      text: body.text,
      screen: body.screen ?? null,
      appVersion: body.appVersion ?? null,
      userAgent: userAgent === "" ? null : userAgent,
      createdAt: now,
    });
    // The account was deleted between the session check and the insert.
    if (!stored) throw ApiError.of("UNAUTHENTICATED");
    return c.json({ id }, 201);
  });
}
