/**
 * Signing a child profile in with a pairing code (docs/spec/06-auth.md §9.4, 05 §Auth & account
 * `POST /api/v1/auth/pair`, 08 T33, T36; alpha A34). Public, but state-changing: the Origin rule
 * applies as to any cookie-carrying write (the request rules, ahead of this), and a request with
 * an `Authorization` header is refused. With `CHILD_PROFILES` off it is the `404` of an
 * unregistered path, ahead of everything else here (06 §9.1).
 *
 * In order: the code's form (`400 BAD_REQUEST`), the client's IP buckets (every well-formed code
 * counts, `429`), then the lookup, the same for every well-formed code: one guarded statement
 * takes the code only while it is live and its child eligible. Every failure after that is the
 * same `400 INVALID_CODE`, counted instance-wide for the alert. A taken code signs the child in:
 * its session, the end of the session the device carried, the eviction of a fourth device and
 * `child_paired`, in one batch; then the notices, each under the household notice cap.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { pairRoute } from "@your-move/shared";
import type { Context, MiddlewareHandler } from "hono";

import { childPaused } from "../accounts/children.js";
import type { NormalisedEmail } from "../accounts/email.js";
import { clientBucketsOf } from "../auth/client-buckets.js";
import { alertOncePerWindow, checkLimits } from "../auth/limits.js";
import { bucketChecks } from "../auth/otp.js";
import {
  hashSessionToken,
  newSessionToken,
  readSessionCookie,
  sessionCookie,
  slidingExpiry,
  storedUserAgent,
} from "../auth/session.js";
import { isLocalDev } from "../config/local-dev.js";
import type { Subkeys } from "../crypto/subkeys.js";
import type { EmailMessage } from "../email/sender.js";
import {
  approximateTime,
  childDeviceMovedEmail,
  childPairedEmail,
  type TemplateContext,
} from "../email/templates.js";
import { ApiError } from "../http/api-error.js";
import { background } from "../http/background.js";
import { errorBody } from "../http/error-log.js";
import type { AppEnv, Platform } from "../platform.js";
import { takeHouseholdNoticeRoom } from "./notices.js";
import { canonicalPairingCode, hashPairingCode } from "./pairing-code.js";

/** The most devices a child profile is signed in on at once (06 §9.4). */
const MAX_CHILD_SESSIONS = 3;

export interface PairRouteOptions {
  readonly platform: Platform;
  readonly keys: () => Promise<Subkeys>;
}

export function registerPairRoute(app: OpenAPIHono<AppEnv>, options: PairRouteOptions): void {
  const { platform } = options;
  const { config, repos } = platform;
  const localDev = isLocalDev(config);
  const now = (): number => platform.now().getTime();
  const templateContext = (): TemplateContext => ({
    appName: config.appName,
    publicUrl: config.publicUrl,
    requestedAt: approximateTime(platform.now()),
  });

  /** With `CHILD_PROFILES` off, the `404` of an unregistered path, before the body is read. */
  const settingOff: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (config.childProfiles === null) {
      return c.json(errorBody(c, "NOT_FOUND", "Not found."), 404);
    }
    return next();
  };
  app.use(pairRoute.path, settingOff);

  /**
   * Sends one notice to a managing adult, if the household notice cap has room (08 §4.2). It only
   * informs: skipped over the cap, and a failure to count it is logged by class (09 §5), the
   * pairing having happened.
   */
  const notify = async (
    c: Context<AppEnv>,
    adultId: string,
    build: (to: NormalisedEmail) => EmailMessage,
  ): Promise<void> => {
    try {
      const adult = await repos.users.findById(adultId);
      const to = adult?.email ?? null;
      if (to === null) return;
      if (!(await takeHouseholdNoticeRoom(platform, now()))) return;
      const notice = build(to);
      background(c, platform, () => platform.email.send(notice));
    } catch (error) {
      platform.log.error("pairing notice not sent", {
        errorClass: error instanceof Error ? error.constructor.name : typeof error,
      });
    }
  };

  app.openapi(pairRoute, async (c) => {
    const childProfiles = config.childProfiles;
    if (childProfiles === null) throw ApiError.of("NOT_FOUND");
    // Public, cookie or none: a token never signs a child in (05 §Token scopes).
    if (c.req.header("Authorization") !== undefined) throw ApiError.of("BAD_REQUEST");
    const code = canonicalPairingCode(c.req.valid("json").code);
    if (code === null) throw ApiError.of("BAD_REQUEST");
    const keys = await options.keys();
    const buckets = await clientBucketsOf(platform, c, keys);
    if (buckets === null) throw ApiError.of("BAD_REQUEST");
    const at = now();
    const ip = await checkLimits(repos, config, at, bucketChecks(buckets, "PAIR_IP_HOUR", 1));
    if (ip.some((result) => result.exceeded)) throw ApiError.of("RATE_LIMITED");

    const ages = { minAge: config.minAge, adultAge: childProfiles.adultAge };
    const childId = await repos.household.takePairingCode(
      await hashPairingCode(keys, code),
      at,
      ages,
    );
    const presented = readSessionCookie(c.req.header("Cookie"), localDev);
    const token = newSessionToken();
    const paired =
      childId === null
        ? null
        : await repos.household.pairDevice({
            childId,
            at,
            ages,
            session: {
              id: crypto.randomUUID(),
              tokenHash: await hashSessionToken(token),
              expiresAt: slidingExpiry(at, at, "child"),
              userAgent: storedUserAgent(c.req.header("User-Agent")),
            },
            presentedTokenHash: presented === null ? null : await hashSessionToken(presented),
            maxSessions: MAX_CHILD_SESSIONS,
            ipHash: buckets.ipBuckets[0]?.hash ?? null,
          });
    if (childId === null || paired === null) {
      // Wrong, expired, used or not eligible: one answer (06 §9.4, Q3). Failures only alert,
      // once an hour: refusing them would let anyone stop every family's pairing.
      const [failures] = await checkLimits(repos, config, at, [
        { name: "PAIR_FAIL_GLOBAL_HOUR", key: "all", amount: 1 },
      ]);
      if (failures?.exceeded === true) {
        await alertOncePerWindow(repos, platform.log, "PAIR_FAIL_GLOBAL_HOUR", at);
      }
      throw ApiError.of("INVALID_CODE");
    }

    c.header("Set-Cookie", sessionCookie(token, localDev, "child"));
    const context = templateContext();
    // Each redemption tells the child's adult; ending another child's session tells that child's
    // adult too (06 §9.4, 08 T39). Neither names a child.
    await notify(c, paired.adultId, (to) => childPairedEmail(to, context));
    if (paired.endedUserId !== null && paired.endedUserId !== childId) {
      const ended = await repos.users.findById(paired.endedUserId);
      if (ended?.kind === "child" && ended.ownerUserId !== null) {
        await notify(c, ended.ownerUserId, (to) => childDeviceMovedEmail(to, context));
      }
    }
    const adult = await repos.users.findById(paired.adultId);
    return c.json(
      {
        user: { id: childId, kind: "child" as const, displayName: paired.displayName },
        // As a sign-in's: false, since only an eligible child is signed in (06 §9.4).
        needsOnboarding: childPaused(adult, ages),
      },
      200,
    );
  });
}
