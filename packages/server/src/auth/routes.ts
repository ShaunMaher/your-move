/**
 * The sign-in and account endpoints (docs/spec/05-api.md §Auth & account, 06 §3–§5, §7): OTP
 * request and verify, logout and logout-all, `GET`/`PATCH /me` (with the `emailNudges` setting,
 * 03 §7, and the age confirmation, 06 §5), the under-age exit, and account deletion with a step-up
 * code.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import {
  deleteMeRoute,
  deleteOtpRoute,
  getMeRoute,
  logoutAllRoute,
  logoutRoute,
  type ErrorCode,
  type Me,
  otpRequestRoute,
  otpVerifyRoute,
  PatchMeBodySchema,
  patchMeRoute,
  underAgeRoute,
} from "@your-move/shared";
import type { Context } from "hono";
import { z } from "zod";

import { accountNeedsOnboarding, adultConfirmed } from "../accounts/children.js";
import { validateDisplayName } from "../accounts/display-name.js";
import { normaliseAddress } from "../accounts/email.js";
import { ageConfirmed, needsOnboarding } from "../accounts/onboarding.js";
import { readSettings } from "../accounts/settings.js";
import { isLocalDev } from "../config/local-dev.js";
import type { AppConfig } from "../config/parse.js";
import { emailId, type Subkeys } from "../crypto/subkeys.js";
import type { UserRecord, UserUpdate } from "../db/repositories.js";
import type { EmailMessage } from "../email/sender.js";
import {
  accountDeletedEmail,
  approximateTime,
  deleteAccountCodeEmail,
  signInCodeEmail,
  suspendedNoticeEmail,
  type TemplateContext,
} from "../email/templates.js";
import { type Claimant, claimInvitations } from "../games/claim.js";
import type { AccountDeletion } from "../household/deletion.js";
import { background } from "../http/background.js";
import { errorBody, type ErrorReason } from "../http/error-log.js";
import type { AppEnv, Platform } from "../platform.js";
import { sendInvitationPushes } from "../push/notify.js";
import { clientBucketsOf } from "./client-buckets.js";
import { checkLimits } from "./limits.js";
import {
  issueSignInCode,
  issueStepUpCode,
  type OtpDeps,
  type ClientBuckets,
  chargeNewAccount,
  newAccountAllowed,
  takeOtpEmailRoom,
  verifyCode,
} from "./otp.js";
import { requireSession } from "./require-session.js";
import {
  clearedSessionCookie,
  createSession,
  loadSession,
  readSessionCookie,
  sessionCookie,
} from "./session.js";

type ErrorStatus = 400 | 401 | 403 | 409 | 429;
type Code = Extract<
  ErrorCode,
  | "BAD_REQUEST"
  | "INVALID_CODE"
  | "UNAUTHENTICATED"
  | "SUSPENDED"
  | "ONBOARDING_REQUIRED"
  | "CHILD_NOT_ALLOWED"
  | "WRONG_STATUS"
  | "RATE_LIMITED"
>;

const MESSAGES: Readonly<Record<Code, string>> = {
  BAD_REQUEST: "The request was rejected.",
  INVALID_CODE: "That code is wrong or has expired.",
  UNAUTHENTICATED: "Please sign in.",
  SUSPENDED: "This account is suspended.",
  ONBOARDING_REQUIRED: "Finish setting up your account first.",
  CHILD_NOT_ALLOWED: "That isn't available on this profile.",
  WRONG_STATUS: "Your account is already set up.",
  RATE_LIMITED: "Too many requests. Please wait and try again.",
};

function fail<S extends ErrorStatus, C extends Code>(
  c: Context<AppEnv>,
  status: S,
  code: C,
  reason?: ErrorReason,
) {
  return c.json(errorBody(c, code, MESSAGES[code], reason === undefined ? {} : { reason }), status);
}

/** The account a `Me` describes: a user, and a child profile's managing adult (06 §9). */
interface MeAccount {
  readonly user: UserRecord;
  readonly manager: UserRecord | null;
  /** Whether the user manages a child profile (`managesChildren`, 06 §9.1). */
  readonly managesChildren: boolean;
}

/** Whether a `PATCH /api/v1/me` body sends nothing but `settings.theme` (06 §9.5). */
function onlyTheme(body: z.infer<typeof PatchMeBodySchema>): boolean {
  const { settings, ...others } = body;
  return (
    Object.keys(others).length === 0 && Object.keys(settings ?? {}).every((key) => key === "theme")
  );
}

/** The `Me` view of an account (05 §Auth & account). */
function toMe(account: MeAccount, config: AppConfig): Me {
  const { user, manager } = account;
  const settings = readSettings(user.settings);
  const child = user.kind === "child";
  // Again true for a user re-prompted after a MIN_AGE rise (06 §5); a child's is its adult's
  // (06 §9.5).
  const onboarding = accountNeedsOnboarding(account, config);
  return {
    id: user.id,
    kind: user.kind,
    email: user.email,
    displayName: user.displayName,
    settings: {
      // A child profile's are fixed: everything is an invitation, and it has no address (04).
      whoCanAddMe: child ? "nobody" : (settings.whoCanAddMe ?? "pastOpponents"),
      // Off unless turned on (03 §7).
      emailNudges: child ? false : (settings.emailNudges ?? false),
      theme: settings.theme ?? "system",
      // A child's own: whether its adult lets its devices have push notifications (06 §9.10).
      ...(child ? { notifications: settings.notifications === true } : {}),
    },
    // A child confirms no age (06 §9.3), so there is never one to ask for: no client shows a child
    // the age step or the under-age exit (§9.5), paused or not.
    ageAttested: child || ageConfirmed(user, config.minAge),
    needsOnboarding: onboarding,
    isAdmin: user.email !== null && config.adminEmails.includes(user.email),
    ...(config.childProfiles === null
      ? {}
      : { adultAttested: !child && adultConfirmed(user, config.childProfiles.adultAge) }),
    ...(child ? { adultName: manager?.displayName ?? null } : {}),
    ...(account.managesChildren ? { managesChildren: true as const } : {}),
  };
}

export interface AuthRouteOptions {
  readonly platform: Platform;
  /** HKDF subkeys of `APP_SECRET`, derived once per app. */
  readonly keys: () => Promise<Subkeys>;
  /** Email-invite seats completing onboarding claims at most; the sweep claims the rest. */
  readonly onboardingClaims: number;
  /** Deletes an adult's child profiles before the adult (04 §Account deletion step 1). */
  readonly deletion: AccountDeletion;
  /** Steps the child profiles' deletion takes at most in the request; the sweep does the rest. */
  readonly deletionSteps: number;
}

export function registerAuthRoutes(app: OpenAPIHono<AppEnv>, options: AuthRouteOptions): void {
  const { platform } = options;
  const { config, repos } = platform;
  const localDev = isLocalDev(config);
  const now = (): number => platform.now().getTime();
  const deps = async (): Promise<OtpDeps> => ({
    repos,
    config,
    keys: await options.keys(),
    log: platform.log,
    now: now(),
  });
  const templateContext = (): TemplateContext => ({
    appName: config.appName,
    publicUrl: config.publicUrl,
    requestedAt: approximateTime(platform.now()),
  });
  const send = (c: Context, message: EmailMessage): void => {
    background(c, platform, () => platform.email.send(message));
  };

  /** The client's IP buckets, hashed (08 §4.1), or null when the address is missing. */
  const clientBuckets = (c: Context, keys: Subkeys): Promise<ClientBuckets | null> =>
    clientBucketsOf(platform, c, keys);

  /**
   * Claims the new user's email-invite seats before onboarding answers, so their game list shows
   * the invitations (06 §6.4), and when one is a `normal` invitation sends them the generic
   * invitation push in the background (alpha A20). A failure never fails onboarding: it is logged
   * by class (09 §5) and the sweep claims the seats later.
   */
  const claimAtOnboarding = async (c: Context, claimant: Claimant, at: number): Promise<void> => {
    try {
      const { normal } = await claimInvitations(repos, claimant, at, options.onboardingClaims);
      if (normal > 0 && platform.push.enabled) {
        background(c, platform, () => sendInvitationPushes(platform, [claimant.id]));
      }
    } catch (error) {
      platform.log.error("invite claim at onboarding failed", {
        errorClass: error instanceof Error ? error.constructor.name : typeof error,
      });
    }
  };

  /** The per-user write limit every game write shares (08 §4), on the account writes too (A21-S-3). */
  const writesLimited = async (userId: string, at: number): Promise<boolean> => {
    const [limit] = await checkLimits(repos, config, at, [
      { name: "WRITES_USER_MINUTE", key: userId, amount: 1 },
    ]);
    return limit?.exceeded === true;
  };

  const clearCookie = (c: Context): void => {
    c.header("Set-Cookie", clearedSessionCookie(localDev), { append: true });
  };

  const session = requireSession(platform);
  // Registered before the handlers, so it runs first.
  for (const path of [
    logoutRoute.path,
    logoutAllRoute.path,
    getMeRoute.path,
    underAgeRoute.path,
    deleteOtpRoute.path,
  ]) {
    app.use(path, session);
  }

  app.openapi(otpRequestRoute, async (c) => {
    const email = normaliseAddress(c.req.valid("json").email);
    if (email === null) return fail(c, 400, "BAD_REQUEST", "invalid_email");
    const context = await deps();
    const buckets = await clientBuckets(c, context.keys);
    if (buckets === null) return fail(c, 400, "BAD_REQUEST", "no_client_ip");
    const outcome = await issueSignInCode(context, email, buckets);
    if (outcome.kind === "ip-limited") return fail(c, 429, "RATE_LIMITED");
    // Both messages are built on every path, sent or not, so the work before the response doesn't
    // depend on the outcome (06 §3.2).
    const template = templateContext();
    const codeEmail = signInCodeEmail(email, outcome.code, template);
    const notice = suspendedNoticeEmail(email, template);
    // The background task is scheduled on every path too, and does nothing when nothing may be
    // sent: scheduling only when sending made the silent paths measurably quicker.
    const message =
      outcome.send === null ? null : outcome.send.type === "code" ? codeEmail : notice;
    background(c, platform, () =>
      message === null ? Promise.resolve() : platform.email.send(message),
    );
    return c.json({}, 202);
  });

  /** The `Me` of an account (a sign-in's or a session's), freshly judged (`managesChildren` read now). */
  const meOf = async (user: UserRecord, manager: UserRecord | null): Promise<Me> =>
    toMe(
      {
        user,
        manager,
        managesChildren: user.kind === "human" && (await repos.users.managesChildren(user.id)),
      },
      config,
    );

  app.openapi(otpVerifyRoute, async (c) => {
    const body = c.req.valid("json");
    const email = normaliseAddress(body.email);
    if (email === null) return fail(c, 400, "BAD_REQUEST", "invalid_email");
    const context = await deps();
    const buckets = await clientBuckets(c, context.keys);
    if (buckets === null) return fail(c, 400, "BAD_REQUEST", "no_client_ip");
    const existing = await repos.users.findByEmail(email);
    const outcome = await verifyCode(context, email, "signin", body.code, buckets);
    if (outcome === "limited") return fail(c, 429, "RATE_LIMITED");
    const ipHash = buckets.ipBuckets[0]?.hash ?? null;
    // A suspended account, or one being deleted (04 §Account deletion), is refused exactly like a
    // wrong code, so the answer says nothing about the account.
    if (
      outcome === "invalid" ||
      existing?.suspendedAt != null ||
      existing?.deletionRequestedAt != null
    ) {
      await repos.authEvents.record({
        userId: existing?.id ?? null,
        type: "otp_failed",
        ipHash,
        createdAt: context.now,
      });
      return fail(c, 400, "INVALID_CODE");
    }
    let user = existing;
    if (user === null) {
      // New accounts per IP (08 §4): judged and counted where the account is created, against
      // this request's buckets, so asking for the code from one address and verifying from
      // another can't get round it.
      if (!(await newAccountAllowed(context, buckets))) {
        await repos.authEvents.record({
          userId: null,
          type: "otp_failed",
          ipHash,
          createdAt: context.now,
        });
        return fail(c, 400, "INVALID_CODE");
      }
      const id = crypto.randomUUID();
      user = await repos.users.createOrGetByEmail({
        id,
        email,
        createdAt: context.now,
        updatedAt: context.now,
      });
      // Counted only when this request inserted the row, not when a racing verify did.
      if (user.id === id) await chargeNewAccount(context, buckets);
    }
    // Rotated on sign-in (06 §4): a session this browser presents is replaced, not left behind.
    const presented = readSessionCookie(c.req.header("Cookie"), localDev);
    if (presented !== null) {
      const previous = (await loadSession(repos, presented, context.now))?.active;
      if (previous !== undefined) {
        await repos.sessions.delete(previous.user.id, previous.session.id);
      }
    }
    const token = await createSession(repos, user.id, context.now, c.req.header("User-Agent"));
    await repos.authEvents.record({
      userId: user.id,
      type: "signed_in",
      ipHash,
      createdAt: context.now,
    });
    c.header("Set-Cookie", sessionCookie(token, localDev));
    // A sign-in is always a human's: a child signs in by pairing (06 §9.4).
    const me = await meOf(user, null);
    return c.json({ user: me, needsOnboarding: me.needsOnboarding }, 200);
  });

  app.openapi(logoutRoute, async (c) => {
    const active = c.get("session");
    await repos.sessions.delete(active.user.id, active.session.id);
    clearCookie(c);
    return c.body(null, 204);
  });

  app.openapi(logoutAllRoute, async (c) => {
    const active = c.get("session");
    const body = c.req.valid("json");
    const at = now();
    await repos.sessions.deleteAll(active.user.id);
    if (body.revokeTokens === true) await repos.apiTokens.revokeAll(active.user.id, at);
    // The children's devices and live pairing codes too, when asked (06 §9.9), whatever
    // CHILD_PROFILES says: it only restricts. Nothing for an account that manages none.
    if (body.signOutChildren === true && active.user.kind === "human") {
      await repos.household.signOutChildren(active.user.id, at);
    }
    await repos.authEvents.record({
      userId: active.user.id,
      type: "signed_out_all",
      ipHash: null,
      createdAt: at,
    });
    clearCookie(c);
    return c.body(null, 204);
  });

  app.openapi(getMeRoute, async (c) => {
    const active = c.get("session");
    return c.json(await meOf(active.user, active.manager), 200);
  });

  app.openapi(patchMeRoute, async (c) => {
    const active = c.get("session");
    const body = c.req.valid("json");
    let user = active.user;
    // A child profile changes its theme and nothing else (06 §9.5); the strict schema has already
    // refused unknown fields with 400.
    if (user.kind === "child" && !onlyTheme(body)) return fail(c, 403, "CHILD_NOT_ALLOWED");
    // The adult confirmation exists only while the operator offers child profiles (06 §9.1).
    if (body.adultAttested !== undefined && config.childProfiles === null) {
      // Exactly as the strict schema refuses any unknown field (06 §9.1, A32-P-8).
      return c.json(
        errorBody(c, "BAD_REQUEST", "Invalid request.", { issues: "json:unrecognized_keys" }),
        400,
      );
    }
    const at = now();
    if (await writesLimited(user.id, at)) return fail(c, 429, "RATE_LIMITED");
    // Everything is checked before anything is written, so a refused request changes nothing.
    const named =
      body.displayName === undefined
        ? undefined
        : validateDisplayName(body.displayName, config.appName);
    if (named?.ok === false) return fail(c, 400, "BAD_REQUEST");
    const set: Partial<Omit<UserUpdate, "updatedAt">> = {};
    // A rename (06 §5) is budgeted and logged; a name set before onboarding completes isn't one.
    const renamed = named !== undefined && named.name !== user.displayName;
    const rename = renamed && user.onboardedAt !== null;
    if (renamed) set.displayName = named.name;
    if (body.ageAttested === true && !ageConfirmed(user, config.minAge)) {
      // The confirmation's time and the MIN_AGE in force (06 §5): a later rise re-prompts.
      set.ageAttestedAt = at;
      set.ageAttestedMinAge = config.minAge;
    }
    // Email nudges only once onboarding is done, as this request leaves it: turning them on lifts
    // the address's own `unsubscribed` suppression, which the under-age exit wrote (A21-S-1).
    const after = { ...user, ...set };
    const done = after.displayName !== null && ageConfirmed(after, config.minAge);
    if (body.settings?.emailNudges === true && !done) {
      return fail(c, 403, "ONBOARDING_REQUIRED");
    }
    if (body.adultAttested === true && config.childProfiles !== null) {
      // An onboarded human confirms it, as this request leaves onboarding (06 §9.2).
      if (!done) return fail(c, 403, "ONBOARDING_REQUIRED");
      const { adultAge } = config.childProfiles;
      if (!adultConfirmed(user, adultAge)) {
        // The time and the ADULT_AGE in force: a later rise asks again (06 §9.2).
        set.adultAttestedAt = at;
        set.adultAttestedAge = adultAge;
      }
    }
    if (rename) {
      const [limit] = await checkLimits(repos, config, at, [
        { name: "DISPLAY_NAME_CHANGES_30D", key: user.id, amount: 1 },
      ]);
      if (limit?.exceeded === true) return fail(c, 429, "RATE_LIMITED");
    }
    if (Object.keys(set).length > 0 || user.onboardedAt === null) {
      // The completion is judged on the stored row in the same batch (A21-S-2), so a parallel
      // request bringing the other answer can't leave onboarding undone.
      const saved = await repos.users.saveOnboarding(
        user.id,
        { ...set, updatedAt: at },
        { at, minAge: config.minAge },
      );
      // The account went meanwhile (the under-age exit): this session went with it.
      if (saved.user === null) {
        clearCookie(c);
        return fail(c, 401, "UNAUTHENTICATED");
      }
      user = saved.user;
      // Completing onboarding claims the address's email-invite seats (06 §6.4).
      if (saved.completed && user.email !== null) {
        await claimAtOnboarding(c, { id: user.id, email: user.email }, at);
      }
    }
    if (rename) {
      await repos.authEvents.record({
        userId: user.id,
        type: "display_name_changed",
        ipHash: null,
        createdAt: at,
      });
    }
    const nudges = body.settings?.emailNudges;
    if (nudges !== undefined) {
      if (nudges) {
        // Nudges go to the account's address: an account without one can't have them.
        if (user.email === null) return fail(c, 400, "BAD_REQUEST", "no_email");
        // Records the address's emailId, which a nudges unsubscribe link finds the account by
        // (04 `users.email_id`, 05 §Email links).
        const id = await emailId(await options.keys(), user.email);
        await repos.users.setEmailNudges(user.id, { enabled: true, emailId: id, updatedAt: now() });
      } else {
        await repos.users.setEmailNudges(user.id, { enabled: false, updatedAt: now() });
      }
      // The settings were changed in SQL, key by key: read back what is stored now.
      user = (await repos.users.findById(user.id)) ?? user;
    }
    const theme = body.settings?.theme;
    if (theme !== undefined) {
      await repos.users.setTheme(user.id, theme, now());
      user = (await repos.users.findById(user.id)) ?? user;
    }
    return c.json(await meOf(user, active.manager), 200);
  });

  /**
   * "I'm under MIN_AGE" (06 §5). A new account goes at once, with no step-up code: the short
   * deletion, with its address suppressed and its email seats made inert. A re-prompted account
   * may be a parent's, held by a child, so only this session ends and nothing is deleted (T5).
   */
  app.openapi(underAgeRoute, async (c) => {
    const active = c.get("session");
    const { user } = active;
    if (!needsOnboarding(user, config.minAge)) return fail(c, 409, "WRONG_STATUS");
    const at = now();
    if (await writesLimited(user.id, at)) return fail(c, 429, "RATE_LIMITED");
    const keys = await options.keys();
    // The event is pseudonymous: the hashed IP bucket, never the address (06 §5, 09 §5).
    const ipHash = (await clientBuckets(c, keys))?.ipBuckets[0]?.hash ?? null;
    const signedOut = () => {
      clearCookie(c);
      return c.body(null, 204);
    };
    if (user.onboardedAt === null && user.email !== null) {
      const deleted = await repos.users.underAgeDelete(
        { id: user.id, email: user.email, emailId: await emailId(keys, user.email) },
        { ipHash, createdAt: at },
      );
      if (deleted) return signedOut();
      // Onboarding completed meanwhile: judged again for the account as it is now (06 §5).
      const current = await repos.users.findById(user.id);
      if (current === null) return signedOut();
      if (!needsOnboarding(current, config.minAge)) return fail(c, 409, "WRONG_STATUS");
    }
    // A re-prompted account: this session only, nothing deleted.
    await repos.sessions.delete(user.id, active.session.id);
    await repos.authEvents.record({
      userId: user.id,
      type: "under_age_exit",
      ipHash,
      createdAt: at,
    });
    return signedOut();
  });

  app.openapi(deleteOtpRoute, async (c) => {
    const active = c.get("session");
    const email = active.user.email;
    // The session user's own address is missing (an account without one), not a typed one.
    if (email === null) return fail(c, 400, "BAD_REQUEST", "no_email");
    const issued = await issueStepUpCode(
      await deps(),
      { id: active.user.id, email },
      "delete_account",
    );
    if (issued.kind === "limited") return fail(c, 429, "RATE_LIMITED");
    if (issued.code !== null)
      send(c, deleteAccountCodeEmail(email, issued.code, templateContext()));
    return c.json({}, 202);
  });

  app.openapi(deleteMeRoute, async (c) => {
    const active = c.get("session");
    const email = active.user.email;
    // The session user's own address is missing (an account without one), not a typed one.
    if (email === null) return fail(c, 400, "BAD_REQUEST", "no_email");
    const context = await deps();
    const buckets = await clientBuckets(c, context.keys);
    if (buckets === null) return fail(c, 400, "BAD_REQUEST", "no_client_ip");
    const outcome = await verifyCode(
      context,
      email,
      "delete_account",
      c.req.valid("json").code,
      buckets,
    );
    if (outcome === "limited") return fail(c, 429, "RATE_LIMITED");
    if (outcome === "invalid") return fail(c, 400, "INVALID_CODE");
    // 04 §Account deletion, children first (step 1, 06 §9.11): the adult is marked, then every
    // child, and their game steps run now within the request's budget (none on the Worker).
    // Whatever is left, the adult stays marked and unusable, sessions gone, and the sweep deletes
    // them after their last child (03 §8); the answer, and the confirmation, are the same.
    const childrenGone = await options.deletion.childrenFirst(
      active.user.id,
      options.deletionSteps,
      (task) => {
        background(c, platform, task);
      },
    );
    // The adult's own game steps (resign, cancel, leave) are M4's: until then a deleted user's
    // game rows lose their user, and the lobbies they created lose their join links in the same
    // batch (alpha A18), so no one joins a lobby whose creator has gone.
    if (childrenGone) {
      await repos.users.deleteAccount(
        { id: active.user.id, email },
        {
          userId: active.user.id,
          type: "account_deleted",
          ipHash: buckets.ipBuckets[0]?.hash ?? null,
          createdAt: context.now,
        },
      );
    }
    // The confirmation is informational: over the instance-wide OTP email caps it is skipped, and
    // the account is deleted all the same (06 §7, 08 §4.2). So is a failure to count it: the
    // deletion has happened, so it is logged by class only (09 §5) and the answer is still 204.
    let confirm = false;
    try {
      confirm = await takeOtpEmailRoom(context);
    } catch (error) {
      platform.log.error("account-deleted email not counted", {
        errorClass: error instanceof Error ? error.constructor.name : typeof error,
      });
    }
    if (confirm) send(c, accountDeletedEmail(email, templateContext()));
    clearCookie(c);
    return c.body(null, 204);
  });
}
