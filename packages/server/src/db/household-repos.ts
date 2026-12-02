/**
 * The household repository (docs/spec/06-auth.md §9.3, 04; alpha A33): an adult's child profiles,
 * their two caps as guarded statements, and the deletion of a child profile around its game steps.
 * Written once over the shared schema and run by either adapter's {@link Database}.
 */
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import { SETTINGS_OBJECT } from "./auth-repos.js";
import { type Database, runBatch, runBatchEndingWith } from "./database.js";
import { holdsNoSeat } from "./queries/departures.js";
import { guardedInsert } from "./queries/transition.js";
import type {
  ChildRecord,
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
