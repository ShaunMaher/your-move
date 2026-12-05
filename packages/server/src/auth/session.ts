/**
 * Sessions (docs/spec/06-auth.md §4): a 256-bit random token in an `HttpOnly` cookie, stored only
 * as its SHA-256; sliding expiry 180 days since last use, refreshed at most hourly; an absolute
 * cap of 400 days. A child profile's session (§9.4) lives 30 days since last use and 180 days at
 * most, its cookie as long. Local-dev mode uses the plain `sid` cookie without `Secure` (06 §4,
 * 08 T19).
 */
import { toBase64Url } from "../base64.js";
import type {
  Repositories,
  SessionCutoffs,
  SessionRecord,
  UserRecord,
} from "../db/repositories.js";

const DAY = 86_400_000;
const TOUCH_INTERVAL_MS = 3_600_000;

/** How long a session lives: since its last use, and at most since it was made. */
interface Lifetime {
  readonly slidingMs: number;
  readonly absoluteMs: number;
  /** The cookie's `Max-Age`, in seconds. */
  readonly cookieMaxAgeS: number;
}

/**
 * A session made by a sign-in code, whatever the person's age (06 §4): the cookie lives 400 days,
 * the browser maximum.
 */
const PERSON_LIFETIME: Lifetime = {
  slidingMs: 180 * DAY,
  absoluteMs: 400 * DAY,
  cookieMaxAgeS: 34_560_000,
};

/** A child profile's session (06 §9.4), then a new pairing code. */
const CHILD_LIFETIME: Lifetime = {
  slidingMs: 30 * DAY,
  absoluteMs: 180 * DAY,
  cookieMaxAgeS: 15_552_000,
};

/** The lifetime of a session of an account of this kind. */
function lifetimeOf(kind: UserRecord["kind"]): Lifetime {
  return kind === "child" ? CHILD_LIFETIME : PERSON_LIFETIME;
}

function cookieName(localDev: boolean): string {
  return localDev ? "sid" : "__Host-sid";
}

/** A fresh 256-bit session token. */
export function newSessionToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** SHA-256 of the token, hex: the only form stored (06 §4). */
export async function hashSessionToken(token: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The cookie of a new session of an account of `kind` (a person's by default). */
export function sessionCookie(
  token: string,
  localDev: boolean,
  kind: UserRecord["kind"] = "human",
): string {
  const maxAge = lifetimeOf(kind).cookieMaxAgeS;
  const attributes = ["Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${String(maxAge)}`];
  if (!localDev) attributes.splice(1, 0, "Secure");
  return [`${cookieName(localDev)}=${token}`, ...attributes].join("; ");
}

export function clearedSessionCookie(localDev: boolean): string {
  const attributes = ["Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (!localDev) attributes.splice(1, 0, "Secure");
  return [`${cookieName(localDev)}=`, ...attributes].join("; ");
}

/** The session cookie's value from a `Cookie` header, if present. */
export function readSessionCookie(header: string | undefined, localDev: boolean): string | null {
  if (header === undefined) return null;
  const name = cookieName(localDev);
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      const value = rest.join("=");
      return /^[A-Za-z0-9_-]{43}$/u.test(value) ? value : null;
    }
  }
  return null;
}

/**
 * The sliding expiry after use at `now`, never past the absolute cap of the account's kind. A
 * child's session stores its own shorter cap here, so the cutoffs below need no kind.
 */
export function slidingExpiry(
  createdAt: number,
  now: number,
  kind: UserRecord["kind"] = "human",
): number {
  const lifetime = lifetimeOf(kind);
  return Math.min(now + lifetime.slidingMs, createdAt + lifetime.absoluteMs);
}

/**
 * What "live" means at `now` (06 §4): not past its sliding expiry and within the absolute cap. The
 * session check and every query that needs live sessions (push subscriptions, 03 §7) use it.
 */
export function liveSessionCutoffs(now: number): SessionCutoffs {
  return { expiresAfter: now, createdAfter: now - PERSON_LIFETIME.absoluteMs };
}

function isLive(session: SessionRecord, cutoffs: SessionCutoffs): boolean {
  return session.expiresAt > cutoffs.expiresAfter && session.createdAt > cutoffs.createdAfter;
}

export interface ActiveSession {
  readonly session: SessionRecord;
  readonly user: UserRecord;
  /**
   * A child profile's managing adult (06 §9.3), whose state the child's onboarding and suspension
   * derive from (§9.5, §9.11); null for every other account, and for a child whose adult is gone.
   */
  readonly manager: UserRecord | null;
}

/** A live session, and the `last_seen_at` refresh it is due, if any. */
export interface LoadedSession {
  /** The session as it reads once refreshed. */
  readonly active: ActiveSession;
  /**
   * The refresh (at most hourly), for the caller to run in the background (`waitUntil`, 03 §11)
   * only once the request is let through: a refused request isn't use of the session (06 §9.1).
   */
  readonly touch: (() => Promise<unknown>) | null;
}

/**
 * The live session for a cookie token. An expired session is deleted and answers null, and so does
 * the session of an account being deleted.
 */
export async function loadSession(
  repos: Repositories,
  token: string,
  now: number,
): Promise<LoadedSession | null> {
  const found = await repos.sessions.findByTokenHash(await hashSessionToken(token));
  if (found === null) return null;
  const { session, user } = found;
  if (!isLive(session, liveSessionCutoffs(now))) {
    await repos.sessions.delete(user.id, session.id);
    return null;
  }
  // An account being deleted is unusable from the moment deletion starts (04 §Account deletion):
  // its sessions went with step 1, and one that survived a race is no session either.
  if (user.deletionRequestedAt !== null) return null;
  const manager =
    user.kind === "child" && user.ownerUserId !== null
      ? await repos.users.findById(user.ownerUserId)
      : null;
  if (now - session.lastSeenAt >= TOUCH_INTERVAL_MS) {
    const expiresAt = slidingExpiry(session.createdAt, now, user.kind);
    return {
      active: { session: { ...session, lastSeenAt: now, expiresAt }, user, manager },
      touch: () => repos.sessions.touch(session.id, now, expiresAt),
    };
  }
  return { active: { session, user, manager }, touch: null };
}

/** A user agent as stored for the devices lists (04 `sessions.user_agent`). */
export function storedUserAgent(userAgent: string | undefined): string | null {
  return userAgent?.slice(0, 200) ?? null;
}

/**
 * Creates a session for a user and returns its token (the cookie value). A child profile's
 * (`kind` `child`) gets its own lifetime; pairing creates those in its own batch (06 §9.4), and
 * tests seed them here.
 */
export async function createSession(
  repos: Repositories,
  userId: string,
  now: number,
  userAgent: string | undefined,
  kind: UserRecord["kind"] = "human",
): Promise<string> {
  const token = newSessionToken();
  await repos.sessions.create({
    id: crypto.randomUUID(),
    userId,
    tokenHash: await hashSessionToken(token),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: slidingExpiry(now, now, kind),
    userAgent: storedUserAgent(userAgent),
  });
  return token;
}
