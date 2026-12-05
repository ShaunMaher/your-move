/**
 * The household repository (docs/spec/06-auth.md §9.3, 04; alpha A33): an adult's child profiles,
 * their two caps as guarded statements, and the deletion of a child profile around its game steps.
 * Written once over the shared schema and run by either adapter's {@link Database}.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { NormalisedEmail } from "../accounts/email.js";
import { SETTINGS_OBJECT } from "./auth-repos.js";
import { type Database, runBatch, runBatchEndingWith } from "./database.js";
import { holdsNoSeat } from "./queries/departures.js";
import { guardedInsert } from "./queries/transition.js";
import type {
  ChildDeviceRecord,
  ChildRecord,
  EligibilityAges,
  HouseholdRepo,
  NewChild,
  PendingDeletion,
  SessionCutoffs,
  WindowBudget,
} from "./repositories.js";
import {
  apiTokens,
  authEvents,
  blocks,
  householdLinkChildren,
  pairingCodes,
  pastOpponents,
  pushSubscriptions,
  rateLimits,
  sessions,
  users,
} from "./schema.js";

/** A child profile of this adult whose deletion hasn't started (06 §9.2: ownership first). */
function ownChild(adultId: string, childId: string): SQL | undefined {
  return and(
    eq(users.id, childId),
    eq(users.ownerUserId, adultId),
    eq(users.kind, "child"),
    isNull(users.deletionRequestedAt),
  );
}

/**
 * The child `childId` is **eligible** (06 §9.4): a child profile that isn't suspended or being
 * deleted, whose managing adult is an onboarded human not re-prompted (`MIN_AGE`), adult-confirmed
 * for the current `ADULT_AGE`, and not suspended or being deleted (§9.5's pause, §9.11). The same
 * rule as `childPaused` (accounts/children.ts), read inside the statement it guards. A35 and A36
 * judge whether a child can be picked by it too.
 */
function childEligible(childId: SQL, ages: EligibilityAges): SQL {
  return sql`EXISTS (SELECT 1 FROM ${users} AS child JOIN ${users} AS adult ON adult.id = child.owner_user_id WHERE child.id = ${childId} AND child.kind = 'child' AND child.suspended_at IS NULL AND child.deletion_requested_at IS NULL AND adult.kind = 'human' AND adult.onboarded_at IS NOT NULL AND adult.age_attested_min_age >= ${ages.minAge} AND adult.adult_attested_age >= ${ages.adultAge} AND adult.suspended_at IS NULL AND adult.deletion_requested_at IS NULL)`;
}

/** One more fits the sliding-window budget, read inside the statement it guards (06 §3.1). */
function budgetHasRoom(budget: WindowBudget): SQL {
  return sql`(coalesce((SELECT sum(CASE WHEN ${rateLimits.windowStart} = ${budget.windowStart} THEN ${rateLimits.count} ELSE ${rateLimits.count} * ${budget.previousWeight} END) FROM ${rateLimits} WHERE ${rateLimits.key} = ${budget.key} AND ${rateLimits.windowStart} IN (${budget.windowStart}, ${budget.previousWindowStart})), 0) + 1 <= ${budget.limit})`;
}

/** Raises the budget's current window by one, only while `guard` holds. */
function chargeBudget(db: Database, budget: WindowBudget, guard: SQL) {
  return guardedInsert(
    db,
    rateLimits,
    { key: budget.key, windowStart: budget.windowStart, count: 1 },
    guard,
  ).onConflictDoUpdate({
    target: [rateLimits.key, rateLimits.windowStart],
    set: { count: sql`${rateLimits.count} + 1` },
  });
}

export function householdRepo(db: Database): HouseholdRepo {
  /** The live sessions of the row's user, counted (06 §4). */
  const devices = (live: SessionCutoffs) =>
    sql<number>`(SELECT count(*) FROM ${sessions} WHERE ${sessions.userId} = "users"."id" AND ${sessions.expiresAt} > ${live.expiresAfter} AND ${sessions.createdAt} > ${live.createdAfter})`;

  const listed = (live: SessionCutoffs) => ({
    id: users.id,
    displayName: sql<string>`coalesce(${users.displayName}, '')`,
    settings: users.settings,
    consentVersion: users.childConsentVersion,
    createdAt: users.createdAt,
    deviceCount: devices(live),
  });

  return {
    async children(adultId, live) {
      const rows: ChildRecord[] = await db
        .select(listed(live))
        .from(users)
        .where(
          and(
            eq(users.ownerUserId, adultId),
            eq(users.kind, "child"),
            isNull(users.deletionRequestedAt),
          ),
        )
        .orderBy(asc(users.createdAt), asc(users.id));
      return rows;
    },
    async child(adultId, childId, live) {
      const row: ChildRecord | undefined = await db
        .select(listed(live))
        .from(users)
        .where(ownChild(adultId, childId))
        .get();
      return row ?? null;
    },
    async createChild(child: NewChild, caps) {
      const liveCount = db
        .select({ n: count() })
        .from(users)
        .where(
          and(
            eq(users.ownerUserId, child.adultId),
            eq(users.kind, "child"),
            isNull(users.deletionRequestedAt),
          ),
        );
      const fits = sql`(${liveCount}) < ${caps.maxLive}`;
      // The adult can still manage children: a human, not suspended and not being deleted, judged
      // in the insert itself so a deletion that starts meanwhile can't gain a child (04 §Account
      // deletion). Refused, the answer below is moot: such an adult has no usable session.
      const adultAble = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${child.adultId} AND ${users.kind} = 'human' AND ${users.suspendedAt} IS NULL AND ${users.deletionRequestedAt} IS NULL)`;
      const room = budgetHasRoom(caps.names);
      const inserted = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${child.id})`;
      const [, , , created] = await runBatch(db, [
        guardedInsert(
          db,
          users,
          {
            id: child.id,
            kind: "child",
            ownerUserId: child.adultId,
            displayName: child.displayName,
            childConsentAt: child.at,
            childConsentVersion: child.consentVersion,
            // Created onboarded, like an AI account (06 §9.3).
            onboardedAt: child.at,
            createdAt: child.at,
            updatedAt: child.at,
          },
          sql`${adultAble} AND ${fits} AND ${room}`,
        ),
        chargeBudget(db, caps.names, inserted),
        guardedInsert(
          db,
          authEvents,
          {
            id: crypto.randomUUID(),
            userId: child.adultId,
            type: "child_created",
            ipHash: null,
            createdAt: child.at,
          },
          inserted,
        ),
        db.select({ id: users.id }).from(users).where(eq(users.id, child.id)),
      ]);
      if (Array.isArray(created) && created.length === 1) return "created";
      // Which cap refused it, read afterwards: only for the answer, never for the decision.
      const [current] = await db
        .select({ n: count() })
        .from(users)
        .where(
          and(
            eq(users.ownerUserId, child.adultId),
            eq(users.kind, "child"),
            isNull(users.deletionRequestedAt),
          ),
        );
      return (current?.n ?? 0) >= caps.maxLive ? "too_many" : "names_limited";
    },
    async renameChild(adultId, childId, rename, names) {
      const renamed = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${childId} AND ${users.displayName} = ${rename.displayName} AND ${users.updatedAt} = ${rename.at})`;
      const changed = await runBatchEndingWith(
        db,
        [
          db
            .update(users)
            .set({ displayName: rename.displayName, updatedAt: rename.at })
            .where(and(ownChild(adultId, childId), budgetHasRoom(names))),
        ],
        // Counted only when this rename went in: the row now has this name at this time.
        chargeBudget(db, names, renamed).returning({ count: rateLimits.count }),
      );
      if (changed.length === 1) return "renamed";
      // Which it was, read afterwards: only for the answer (a deletion may have started meanwhile).
      const own = await db
        .select({ id: users.id })
        .from(users)
        .where(ownChild(adultId, childId))
        .get();
      return own === undefined ? "missing" : "limited";
    },
    async setChildSettings(adultId, childId, change, at) {
      let settings: SQL = SETTINGS_OBJECT;
      if (change.notifications !== undefined) {
        const value = change.notifications ? "true" : "false";
        settings = sql`json_set(${settings}, '$.notifications', json(${value}))`;
      }
      if (change.theme !== undefined) {
        settings = sql`json_set(${settings}, '$.theme', ${change.theme})`;
      }
      const own = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${ownChild(adultId, childId)})`;
      await runBatch(db, [
        db.update(users).set({ settings, updatedAt: at }).where(ownChild(adultId, childId)),
        // Turned off, its devices' subscriptions go (06 §9.10).
        ...(change.notifications === false
          ? [db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, childId), own))]
          : []),
      ]);
    },
    async renewConsent(adultId, childId, version, at) {
      await db
        .update(users)
        .set({ childConsentAt: at, childConsentVersion: version, updatedAt: at })
        .where(ownChild(adultId, childId));
    },
    async childMarks(adultId) {
      const rows = await db
        .select({ id: users.id, requestedAt: users.deletionRequestedAt })
        .from(users)
        .where(and(eq(users.ownerUserId, adultId), eq(users.kind, "child")))
        .orderBy(asc(users.createdAt), asc(users.id));
      return rows.map((row) => ({ id: row.id, marked: row.requestedAt !== null }));
    },
    async beginDeletion(userIds, at) {
      if (userIds.length === 0) return;
      const ids = [...userIds];
      await runBatch(db, [
        db
          .update(users)
          .set({ deletionRequestedAt: at })
          .where(and(inArray(users.id, ids), isNull(users.deletionRequestedAt))),
        // Push subscriptions go with their sessions (04 `push_subscriptions`).
        db.delete(sessions).where(inArray(sessions.userId, ids)),
        db
          .delete(apiTokens)
          .where(or(inArray(apiTokens.userId, ids), inArray(apiTokens.createdBy, ids))),
        db
          .delete(pairingCodes)
          .where(or(inArray(pairingCodes.childId, ids), inArray(pairingCodes.createdBy, ids))),
      ]);
    },
    async finishChildDeletion(child, at, installed) {
      const started = and(
        eq(users.id, child.id),
        eq(users.kind, "child"),
        isNotNull(users.deletionRequestedAt),
        holdsNoSeat(db, child.id, installed),
      );
      const pending = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${started})`;
      const event = (type: "account_deleted" | "child_deleted", userId: string) =>
        guardedInsert(
          db,
          authEvents,
          { id: crypto.randomUUID(), userId, type, ipHash: null, createdAt: at },
          pending,
        );
      const deleted = await runBatchEndingWith(
        db,
        [
          db
            .delete(blocks)
            .where(
              and(or(eq(blocks.blockerId, child.id), eq(blocks.blockedId, child.id)), pending),
            ),
          db
            .delete(pastOpponents)
            .where(
              and(
                or(eq(pastOpponents.userId, child.id), eq(pastOpponents.otherId, child.id)),
                pending,
              ),
            ),
          db
            .delete(householdLinkChildren)
            .where(and(eq(householdLinkChildren.childId, child.id), pending)),
          db.delete(pairingCodes).where(and(eq(pairingCodes.childId, child.id), pending)),
          // Written while the row still exists (04 step 4): the child's own is nulled with it.
          event("account_deleted", child.id),
          event("child_deleted", child.adultId),
        ],
        db.delete(users).where(started).returning({ id: users.id }),
      );
      return deleted.length === 1;
    },
    async storePairingCode(code) {
      const own = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${ownChild(code.adultId, code.childId)})`;
      const stored = sql`EXISTS (SELECT 1 FROM ${pairingCodes} WHERE ${pairingCodes.childId} = ${code.childId} AND ${pairingCodes.codeHash} = ${code.codeHash})`;
      const [, , rows] = await runBatch(db, [
        // One live code per child: a new one replaces it (04 `pairing_codes`).
        guardedInsert(
          db,
          pairingCodes,
          {
            childId: code.childId,
            codeHash: code.codeHash,
            createdBy: code.adultId,
            createdAt: code.at,
            expiresAt: code.expiresAt,
          },
          own,
        ).onConflictDoUpdate({
          target: pairingCodes.childId,
          set: {
            codeHash: code.codeHash,
            createdBy: code.adultId,
            createdAt: code.at,
            expiresAt: code.expiresAt,
          },
        }),
        guardedInsert(
          db,
          authEvents,
          {
            id: crypto.randomUUID(),
            userId: code.adultId,
            type: "child_pairing_code_created",
            ipHash: null,
            createdAt: code.at,
          },
          stored,
        ),
        db
          .select({ id: pairingCodes.childId })
          .from(pairingCodes)
          .where(
            and(eq(pairingCodes.childId, code.childId), eq(pairingCodes.codeHash, code.codeHash)),
          ),
      ]);
      return Array.isArray(rows) && rows.length === 1;
    },
    async redeemPairingCode(redemption) {
      const { codeHash, at, session } = redemption;
      // Every statement after the first is guarded on the new session existing, so only a live
      // code of an eligible child does anything, and one code can't be redeemed twice (06 §9.4).
      const created = sql`EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.id} = ${session.id})`;
      /** The child the new session belongs to, read from that session. */
      const child = sql`(SELECT ${sessions.userId} FROM ${sessions} WHERE ${sessions.id} = ${session.id})`;
      const live = sql`EXISTS (SELECT 1 FROM ${pairingCodes} WHERE ${pairingCodes.codeHash} = ${codeHash} AND ${pairingCodes.expiresAt} > ${at} AND ${childEligible(sql`${pairingCodes.childId}`, redemption.ages)})`;
      // The child's live sessions to keep: the new one, then the most recently seen (06 §9.4).
      const kept = db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.userId, child), gt(sessions.expiresAt, at)))
        .orderBy(
          desc(sql`${sessions.id} = ${session.id}`),
          desc(sessions.lastSeenAt),
          desc(sessions.createdAt),
          desc(sessions.id),
        )
        .limit(redemption.maxSessions);
      const presented =
        redemption.presentedTokenHash === null
          ? null
          : and(eq(sessions.tokenHash, redemption.presentedTokenHash), created);
      // Read before it ends: whose session the device carried, and who manages them (08 T39).
      // No two selected columns share a name: D1's batch maps rows by column name.
      const managing = alias(users, "managing");
      const endedOwner = db
        .select({
          userId: users.id,
          kind: users.kind,
          adultId: users.ownerUserId,
          adultEmail: managing.email,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .leftJoin(managing, eq(managing.id, users.ownerUserId))
        .where(presented ?? undefined);
      const results = await runBatch(db, [
        guardedInsert(
          db,
          sessions,
          {
            id: session.id,
            userId: sql`(SELECT ${pairingCodes.childId} FROM ${pairingCodes} WHERE ${pairingCodes.codeHash} = ${codeHash})`,
            tokenHash: session.tokenHash,
            createdAt: at,
            lastSeenAt: at,
            expiresAt: session.expiresAt,
            userAgent: session.userAgent,
          },
          live,
        ),
        // Single use: the code goes in the batch that used it (08 T33).
        db.delete(pairingCodes).where(and(eq(pairingCodes.codeHash, codeHash), created)),
        ...(presented === null
          ? []
          : [
              endedOwner,
              // The device's earlier session, whoever's, ends here (06 §9.4, 08 T36).
              db.delete(sessions).where(presented),
            ]),
        // A fourth device evicts the least recently seen; dead sessions go too. Their push
        // subscriptions cascade (04), so the eviction is a complete revocation (06 §4).
        db
          .delete(sessions)
          .where(
            and(
              eq(sessions.userId, child),
              created,
              or(lte(sessions.expiresAt, at), notInArray(sessions.id, kept)),
            ),
          ),
        guardedInsert(
          db,
          authEvents,
          {
            id: crypto.randomUUID(),
            userId: child,
            type: "child_paired",
            ipHash: redemption.ipHash,
            createdAt: at,
          },
          created,
        ),
        db
          .select({
            childId: users.id,
            displayName: users.displayName,
            adultId: users.ownerUserId,
            adultEmail: managing.email,
          })
          .from(users)
          .innerJoin(managing, eq(managing.id, users.ownerUserId))
          .where(and(eq(users.id, child), created)),
      ]);
      const paired = (
        results.at(-1) as {
          childId: string;
          displayName: string | null;
          adultId: string | null;
          adultEmail: string | null;
        }[]
      )[0];
      if (paired === undefined || paired.adultId === null) return null;
      const ended =
        presented === null
          ? undefined
          : (
              results[2] as {
                userId: string;
                kind: string;
                adultId: string | null;
                adultEmail: string | null;
              }[]
            )[0];
      // A different child's session moved: its managing adult is told (08 T39).
      const movedFrom =
        ended?.kind === "child" && ended.userId !== paired.childId && ended.adultId !== null
          ? { id: ended.adultId, email: ended.adultEmail as NormalisedEmail | null }
          : null;
      return {
        childId: paired.childId,
        displayName: paired.displayName ?? "",
        adult: { id: paired.adultId, email: paired.adultEmail as NormalisedEmail | null },
        movedFrom,
      };
    },
    async childDevices(adultId, childId, live) {
      const rows: ChildDeviceRecord[] = await db
        .select({
          id: sessions.id,
          createdAt: sessions.createdAt,
          lastSeenAt: sessions.lastSeenAt,
          userAgent: sessions.userAgent,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(
          and(
            ownChild(adultId, childId),
            gt(sessions.expiresAt, live.expiresAfter),
            gt(sessions.createdAt, live.createdAfter),
          ),
        )
        .orderBy(desc(sessions.lastSeenAt), desc(sessions.createdAt), asc(sessions.id));
      return rows;
    },
    async signOutChildDevice(adultId, childId, sessionId, at) {
      const theirs = and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, childId),
        sql`EXISTS (SELECT 1 FROM ${users} WHERE ${ownChild(adultId, childId)})`,
      );
      const [, deleted] = await runBatch(db, [
        // Written while the session still exists, so only a real sign-out is recorded.
        guardedInsert(
          db,
          authEvents,
          {
            id: crypto.randomUUID(),
            userId: adultId,
            type: "child_device_signed_out",
            ipHash: null,
            createdAt: at,
          },
          sql`EXISTS (SELECT 1 FROM ${sessions} WHERE ${theirs})`,
        ),
        db.delete(sessions).where(theirs).returning({ id: sessions.id }),
      ]);
      return Array.isArray(deleted) && deleted.length === 1;
    },
    async signOutChildDevices(adultId, childId, at) {
      const own = sql`EXISTS (SELECT 1 FROM ${users} WHERE ${ownChild(adultId, childId)})`;
      await runBatch(db, [
        guardedInsert(
          db,
          authEvents,
          {
            id: crypto.randomUUID(),
            userId: adultId,
            type: "child_device_signed_out",
            ipHash: null,
            createdAt: at,
          },
          own,
        ),
        db.delete(sessions).where(and(eq(sessions.userId, childId), own)),
        // A code someone may have seen stops working too (06 §9.9, alpha A34 review S-3).
        db.delete(pairingCodes).where(and(eq(pairingCodes.childId, childId), own)),
      ]);
    },
    async signOutChildren(adultId, at) {
      const children = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.ownerUserId, adultId), eq(users.kind, "child")));
      await runBatch(db, [
        guardedInsert(
          db,
          authEvents,
          {
            id: crypto.randomUUID(),
            userId: adultId,
            type: "child_device_signed_out",
            ipHash: null,
            createdAt: at,
          },
          sql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.ownerUserId} = ${adultId} AND ${users.kind} = 'child')`,
        ),
        db.delete(sessions).where(inArray(sessions.userId, children)),
        db.delete(pairingCodes).where(inArray(pairingCodes.childId, children)),
      ]);
    },
    async deleteExpiredPairingCodes(now, limit) {
      const due = db
        .select({ childId: pairingCodes.childId })
        .from(pairingCodes)
        .where(lte(pairingCodes.expiresAt, now))
        .orderBy(asc(pairingCodes.expiresAt), asc(pairingCodes.childId))
        .limit(limit);
      const rows = await db
        .delete(pairingCodes)
        .where(inArray(pairingCodes.childId, due))
        .returning({ childId: pairingCodes.childId });
      return rows.length;
    },
    async pendingDeletions(limit) {
      const rows = await db
        .select({
          id: users.id,
          kind: users.kind,
          ownerUserId: users.ownerUserId,
          email: users.email,
        })
        .from(users)
        .where(isNotNull(users.deletionRequestedAt))
        // Children before adults (04 step 1), then the longest waiting.
        .orderBy(
          sql`CASE WHEN ${users.kind} = 'child' THEN 0 ELSE 1 END`,
          asc(users.deletionRequestedAt),
          asc(users.id),
        )
        .limit(limit);
      return rows as PendingDeletion[];
    },
    async stalledDeletions(before) {
      const row = await db
        .select({ n: count() })
        .from(users)
        .where(lt(users.deletionRequestedAt, before))
        .get();
      return row?.n ?? 0;
    },
  };
}
