/**
 * Managing child profiles (docs/spec/05-api.md §Households and child profiles, 06 §9.1–§9.4,
 * §9.9, §9.11; alpha A33, A34): the list, create, change and delete routes, the household step-up
 * codes (`POST /api/v1/me/step-up/otp`), pairing codes, and a child's devices with their sign-out.
 * Every route is registered whatever the config, so the API document doesn't depend on it; with
 * `CHILD_PROFILES` off a guard ahead of the session answers the `404` of an unregistered path,
 * except the list, the delete and the devices routes for an adult who manages child profiles
 * (06 §9.1).
 *
 * Each handler works in the order 06 §9.2 sets: the session (a child profile's is refused by the
 * Child column, 06 §9.5), the body's schema, the per-user write limit for a write, then every id
 * resolved against the viewer's own household (`404`), then the body's own checks (a display
 * name's rules), then the gate, then the write.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import {
  CHILD_CONSENT_VERSION,
  type ChildSchema,
  createChildRoute,
  createPairingCodeRoute,
  deleteChildRoute,
  listChildDevicesRoute,
  listChildrenRoute,
  signOutChildDeviceRoute,
  signOutChildDevicesRoute,
  stepUpOtpRoute,
  updateChildRoute,
} from "@your-move/shared";
import type { Context, MiddlewareHandler } from "hono";
import type { z } from "zod";

import { adultConfirmed } from "../accounts/children.js";
import { validateDisplayName } from "../accounts/display-name.js";
import { readSettings } from "../accounts/settings.js";
import { checkLimits, liveLimitOf, windowBudget } from "../auth/limits.js";
import { issueStepUpCode } from "../auth/otp.js";
import { requireSession } from "../auth/require-session.js";
import { liveSessionCutoffs, loadSession, readSessionCookie } from "../auth/session.js";
import { isLocalDev } from "../config/local-dev.js";
import type { Subkeys } from "../crypto/subkeys.js";
import type { ChildRecord } from "../db/repositories.js";
import {
  approximateTime,
  childDeletedEmail,
  householdCodeEmail,
  type TemplateContext,
} from "../email/templates.js";
import { ApiError } from "../http/api-error.js";
import { background } from "../http/background.js";
import { errorBody } from "../http/error-log.js";
import { honoPath } from "../http/hono-path.js";
import type { AppEnv, Platform } from "../platform.js";
import type { AccountDeletion } from "./deletion.js";
import { type Gate, passGate, strictest } from "./gates.js";
import { takeHouseholdNoticeRoom } from "./notices.js";
import { generatePairingCode, hashPairingCode, PAIRING_CODE_TTL_MS } from "./pairing-code.js";

export interface HouseholdRouteOptions {
  readonly platform: Platform;
  readonly keys: () => Promise<Subkeys>;
  readonly deletion: AccountDeletion;
  /**
   * Steps one child deletion takes at most in the request after step 1 (a game's departure or the
   * finishing batch each; 0 on the Worker); the sweep does the rest.
   */
  readonly deletionSteps: number;
}

type Child = z.infer<typeof ChildSchema>;

/** A child's settings as the list shows them: anything unset counts as the default. */
function childSettings(json: string): Child["settings"] {
  const stored = readSettings(json);
  // Off unless the managing adult turned it on (06 §9.10).
  return { notifications: stored.notifications === true, theme: stored.theme ?? "system" };
}

function childView(record: ChildRecord): Child {
  return {
    id: record.id,
    displayName: record.displayName,
    settings: childSettings(record.settings),
    consentRequired: record.consentVersion !== CHILD_CONSENT_VERSION,
    createdAt: record.createdAt,
    deviceCount: record.deviceCount,
  };
}

/** The paths of this module's household routes, as Hono matches them. */
const CHILDREN_PATH = listChildrenRoute.path;
const CHILD_PATH = honoPath(updateChildRoute.path);
const PAIRING_CODE_PATH = honoPath(createPairingCodeRoute.path);
const DEVICES_PATH = honoPath(listChildDevicesRoute.path);
const DEVICE_PATH = honoPath(signOutChildDeviceRoute.path);

export function registerHouseholdRoutes(
  app: OpenAPIHono<AppEnv>,
  options: HouseholdRouteOptions,
): void {
  const { platform } = options;
  const { config, repos } = platform;
  const localDev = isLocalDev(config);
  const now = (): number => platform.now().getTime();
  const gateDeps = { platform, keys: options.keys };
  const { deletion } = options;
  const templateContext = (): TemplateContext => ({
    appName: config.appName,
    publicUrl: config.publicUrl,
    requestedAt: approximateTime(platform.now()),
  });

  const unregistered = (c: Context<AppEnv>) => c.json(errorBody(c, "NOT_FOUND", "Not found."), 404);

  /**
   * With `CHILD_PROFILES` off (06 §9.1): the `404` of an unregistered path, signed in or not,
   * except the reading and restricting routes kept for a session of an adult who manages child
   * profiles (the list, the delete, the devices and their sign-out: every `GET` and `DELETE` here),
   * which go on to the session gate and answer as with the setting on.
   */
  const settingOff: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (config.childProfiles !== null) return next();
    const kept = c.req.method === "GET" || c.req.method === "DELETE";
    if (!kept || c.req.header("Authorization") !== undefined) return unregistered(c);
    const token = readSessionCookie(c.req.header("Cookie"), localDev);
    // Not refreshed here: requireSession does that once the request passes (an expired session
    // is deleted, as anywhere a session is read).
    const loaded = token === null ? null : await loadSession(repos, token, now());
    const active = loaded?.active ?? null;
    if (active?.user.kind !== "human") return unregistered(c);
    if (!(await repos.users.managesChildren(active.user.id))) return unregistered(c);
    return next();
  };

  const session = requireSession(platform);
  for (const path of [CHILDREN_PATH, CHILD_PATH, PAIRING_CODE_PATH, DEVICES_PATH, DEVICE_PATH]) {
    // Registered before the handlers, the guard first, so each runs before the route.
    app.use(path, settingOff);
    app.use(path, session);
  }
  app.use(stepUpOtpRoute.path, session);

  /** The per-user write limit every write shares (05 §Households, 08 §4). */
  const writeLimit = async (userId: string): Promise<void> => {
    const [limit] = await checkLimits(repos, config, now(), [
      { name: "WRITES_USER_MINUTE", key: userId, amount: 1 },
    ]);
    if (limit?.exceeded === true) throw ApiError.of("RATE_LIMITED");
  };

  /** One of the viewer's own child profiles, or the `404` (06 §9.2: ownership first). */
  const ownChild = async (adultId: string, childId: string): Promise<ChildRecord> => {
    const child = await repos.household.child(adultId, childId, liveSessionCutoffs(now()));
    if (child === null) throw ApiError.of("NOT_FOUND");
    return child;
  };

  /** A display name by 06 §5.1's rules, or `400`. */
  const displayName = (input: string): string => {
    const named = validateDisplayName(input, config.appName);
    if (!named.ok) throw ApiError.of("BAD_REQUEST");
    return named.name;
  };

  app.openapi(stepUpOtpRoute, async (c) => {
    const { user } = c.get("session");
    // The household purposes exist only while the operator offers child profiles (06 §9.1).
    if (config.childProfiles === null) throw ApiError.of("BAD_REQUEST");
    if (!adultConfirmed(user, config.childProfiles.adultAge)) {
      throw ApiError.of("ADULT_CONFIRMATION_REQUIRED");
    }
    // An adult-confirmed account is a person with an address.
    if (user.email === null) throw ApiError.of("BAD_REQUEST");
    const { purpose } = c.req.valid("json");
    const issued = await issueStepUpCode(
      { repos, config, keys: await options.keys(), log: platform.log, now: now() },
      { id: user.id, email: user.email },
      purpose,
    );
    if (issued.kind === "limited") throw ApiError.of("RATE_LIMITED");
    if (issued.code !== null) {
      const email = householdCodeEmail(user.email, purpose, issued.code, templateContext());
      background(c, platform, () => platform.email.send(email));
    }
    return c.json({}, 202);
  });

  app.openapi(listChildrenRoute, async (c) => {
    const { user } = c.get("session");
    const children = await repos.household.children(user.id, liveSessionCutoffs(now()));
    return c.json({ children: children.map(childView) }, 200);
  });

  app.openapi(createChildRoute, async (c) => {
    const { user } = c.get("session");
    const body = c.req.valid("json");
    await writeLimit(user.id);
    const name = displayName(body.displayName);
    await passGate(gateDeps, c, "adult", {
      purpose: "child_create",
      stepUpCode: body.stepUpCode,
    });
    const at = now();
    const childId = crypto.randomUUID();
    const created = await repos.household.createChild(
      {
        id: childId,
        adultId: user.id,
        displayName: name,
        // The server's own wording version, never a client-sent one (06 §9.2).
        consentVersion: CHILD_CONSENT_VERSION,
        at,
      },
      {
        maxLive: liveLimitOf(config, "CHILDREN_PER_ADULT"),
        names: windowBudget(config, "CHILD_NAMES_30D", user.id, at),
      },
    );
    if (created === "too_many") throw ApiError.of("TOO_MANY_CHILDREN");
    if (created === "names_limited") throw ApiError.of("RATE_LIMITED");
    return c.json({ id: childId, displayName: name }, 201);
  });

  app.openapi(updateChildRoute, async (c) => {
    const { user } = c.get("session");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    await writeLimit(user.id);
    const child = await ownChild(user.id, id);
    const name = body.displayName === undefined ? undefined : displayName(body.displayName);
    const settings = body.settings ?? {};
    const gates: Gate[] = [];
    if (body.consent === true) gates.push("adult");
    if (name !== undefined || settings.theme !== undefined) gates.push("onboarded");
    if (settings.notifications === true) gates.push("onboarded");
    const gate = strictest(gates);
    // The renewal is the only adult field, so the consent gate itself never applies here.
    await passGate(gateDeps, c, gate, { purpose: "household", stepUpCode: body.stepUpCode });
    const at = now();
    // The rename first: refused by its budget, nothing else is written.
    if (name !== undefined && name !== child.displayName) {
      const renamed = await repos.household.renameChild(
        user.id,
        id,
        { displayName: name, at },
        windowBudget(config, "CHILD_NAMES_30D", user.id, at),
      );
      if (renamed === "missing") throw ApiError.of("NOT_FOUND");
      if (renamed === "limited") throw ApiError.of("RATE_LIMITED");
    }
    if (body.consent === true) {
      await repos.household.renewConsent(user.id, id, CHILD_CONSENT_VERSION, at);
    }
    if (settings.notifications !== undefined || settings.theme !== undefined) {
      await repos.household.setChildSettings(
        user.id,
        id,
        {
          ...(settings.notifications === undefined
            ? {}
            : { notifications: settings.notifications }),
          ...(settings.theme === undefined ? {} : { theme: settings.theme }),
        },
        at,
      );
    }
    // Read back as listed; deleted meanwhile is the 404 of a child that isn't there.
    return c.json(childView(await ownChild(user.id, id)), 200);
  });

  app.openapi(deleteChildRoute, async (c) => {
    const { user } = c.get("session");
    const { id } = c.req.valid("param");
    await writeLimit(user.id);
    await ownChild(user.id, id);
    // Removing is always allowed: no gate (06 §9.3). What the request leaves, the sweep finishes.
    await deletion.child({ id, adultId: user.id }, options.deletionSteps, (task) => {
      background(c, platform, task);
    });
    // The notice only informs: skipped over its cap, and a failure to count it is logged by class
    // (09 §5), the deletion having happened.
    if (user.email !== null) {
      const to = user.email;
      try {
        if (await takeHouseholdNoticeRoom(platform, now())) {
          const notice = childDeletedEmail(to, templateContext());
          background(c, platform, () => platform.email.send(notice));
        }
      } catch (error) {
        platform.log.error("child-deleted notice not counted", {
          errorClass: error instanceof Error ? error.constructor.name : typeof error,
        });
      }
    }
    return c.body(null, 204);
  });

  app.openapi(createPairingCodeRoute, async (c) => {
    const { user } = c.get("session");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    await writeLimit(user.id);
    const child = await ownChild(user.id, id);
    // An adult action about this child: its consent must be current, and a sign-in in the last
    // 15 minutes stands in for the step-up (06 §9.2).
    await passGate(gateDeps, c, "adult", {
      purpose: "child_pair",
      stepUpCode: body.stepUpCode,
      consentVersion: child.consentVersion,
      recentSignIn: true,
    });
    const at = now();
    const [limit] = await checkLimits(repos, config, at, [
      { name: "PAIRING_CODES_USER_DAY", key: user.id, amount: 1 },
    ]);
    if (limit?.exceeded === true) throw ApiError.of("RATE_LIMITED");
    // The code leaves the server once, in this answer: only its keyed hash is stored (06 §9.4).
    const code = generatePairingCode();
    const expiresAt = at + PAIRING_CODE_TTL_MS;
    const stored = await repos.household.storePairingCode({
      childId: id,
      adultId: user.id,
      codeHash: await hashPairingCode(await options.keys(), code),
      at,
      expiresAt,
    });
    // Deleted meanwhile: the 404 of a child that isn't there.
    if (!stored) throw ApiError.of("NOT_FOUND");
    return c.json({ code, expiresAt }, 201);
  });

  app.openapi(listChildDevicesRoute, async (c) => {
    const { user } = c.get("session");
    const { id } = c.req.valid("param");
    await ownChild(user.id, id);
    const devices = await repos.household.childDevices(user.id, id, liveSessionCutoffs(now()));
    return c.json({ devices }, 200);
  });

  app.openapi(signOutChildDeviceRoute, async (c) => {
    const { user } = c.get("session");
    const { id, sessionId } = c.req.valid("param");
    await writeLimit(user.id);
    await ownChild(user.id, id);
    // Restricting is never gated (06 §9.2). The push subscription goes with the session (04).
    const signedOut = await repos.household.signOutChildDevice(user.id, id, sessionId, now());
    if (!signedOut) throw ApiError.of("NOT_FOUND");
    return c.body(null, 204);
  });

  app.openapi(signOutChildDevicesRoute, async (c) => {
    const { user } = c.get("session");
    const { id } = c.req.valid("param");
    await writeLimit(user.id);
    await ownChild(user.id, id);
    await repos.household.signOutChildDevices(user.id, id, now());
    return c.body(null, 204);
  });
}
