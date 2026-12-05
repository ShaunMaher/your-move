/**
 * The one shared database schema (docs/spec/04-data-model.md), SQLite dialect for both D1 and the
 * Node driver. `drizzle-kit generate` turns it into the SQL migrations in
 * `packages/server/migrations/`, which are reviewed and committed (11 §3).
 *
 * Conventions (04): ids are TEXT UUIDs, timestamps INTEGER milliseconds since the epoch (UTC), JSON
 * columns TEXT parsed by Zod on read, emails stored normalised. Columns marked SECRET are secret
 * game state and never reach a client (04 invariant 4).
 *
 * Only the core's repository implementations (`src/db/`) import this module; everything else uses
 * the repository interfaces (03 §4).
 */
import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** `created_at` and `updated_at`, both required. */
const timestamps = {
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
};

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    /** `child` is a child profile (06 §9), with `owner_user_id` its managing adult. */
    kind: text("kind", { enum: ["human", "agent", "child"] })
      .notNull()
      .default("human"),
    ownerUserId: text("owner_user_id").references((): AnySQLiteColumn => users.id, {
      onDelete: "cascade",
    }),
    email: text("email").unique(),
    /**
     * The address's `emailId` (09 §1.1), set when email nudges are turned on, so a `nudges`
     * unsubscribe token can find the account (05 §Email links).
     */
    emailId: text("email_id").unique(),
    displayName: text("display_name"),
    settings: text("settings").notNull().default("{}"),
    ageAttestedAt: integer("age_attested_at"),
    ageAttestedMinAge: integer("age_attested_min_age"),
    /** When a human confirmed they are at least `ADULT_AGE`, and the value then (06 §9.2). */
    adultAttestedAt: integer("adult_attested_at"),
    adultAttestedAge: integer("adult_attested_age"),
    /** A child profile's consent: when, and the server's `CHILD_CONSENT_VERSION` (06 §9.2). */
    childConsentAt: integer("child_consent_at"),
    childConsentVersion: text("child_consent_version"),
    onboardedAt: integer("onboarded_at"),
    deletionRequestedAt: integer("deletion_requested_at"),
    suspendedAt: integer("suspended_at"),
    ...timestamps,
  },
  (table) => [index("users_owner_user_id").on(table.ownerUserId)],
);

export const otpChallenges = sqliteTable(
  "otp_challenges",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    purpose: text("purpose", {
      enum: [
        "signin",
        "delete_account",
        "token_create",
        "token_admin",
        "child_create",
        "household",
        "child_pair",
      ],
    }).notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    consumedAt: integer("consumed_at"),
    emailed: integer("emailed").notNull().default(1),
  },
  (table) => [index("otp_challenges_email").on(table.email, table.purpose)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: integer("created_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    userAgent: text("user_agent"),
    /** End of the household step-up window (06 §9.2); never extended by use. */
    householdStepUpUntil: integer("household_step_up_until"),
  },
  (table) => [index("sessions_user_id").on(table.userId)],
);

export const GAME_STATUSES = [
  "lobby",
  "active",
  "finished",
  "declined",
  "cancelled",
  "expired",
] as const;

export const games = sqliteTable(
  "games",
  {
    id: text("id").primaryKey(),
    gameType: text("game_type").notNull(),
    gameVersion: integer("game_version").notNull(),
    /** Resolved options, JSON (public). */
    options: text("options").notNull(),
    status: text("status", { enum: GAME_STATUSES }).notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    seats: integer("seats").notNull(),
    turnTimeoutDays: integer("turn_timeout_days").notNull(),
    seatOrder: text("seat_order", { enum: ["join", "random"] }).notNull(),
    aiAssistance: text("ai_assistance", { enum: ["off", "allowed"] }).notNull(),
    /** SECRET: module state JSON; NULL in the lobby. */
    state: text("state"),
    /** SECRET: random draws consumed at start. */
    setupRng: text("setup_rng"),
    /** JSON `{ seats: { view, summary }[], public: { view, summary } }`; one seat per player. */
    finalViews: text("final_views"),
    version: integer("version").notNull().default(0),
    writeToken: text("write_token"),
    actionCount: integer("action_count").notNull().default(0),
    lastActionAt: integer("last_action_at").notNull(),
    endReason: text("end_reason"),
    ...timestamps,
    startedAt: integer("started_at"),
    endedAt: integer("ended_at"),
    /**
     * The one rematch of a finished game (05 `POST /api/v1/games/:id/rematch`): set in the batch
     * that creates it, only while NULL. Unique, so a game is the rematch of at most one game. No
     * `ON DELETE` action: games are never deleted, and drizzle-kit's `ADD COLUMN` drops one (04).
     */
    rematchGameId: text("rematch_game_id")
      .unique()
      .references((): AnySQLiteColumn => games.id),
  },
  (table) => [
    index("games_status").on(table.status, table.gameType),
    index("games_created_by").on(table.createdBy),
  ],
);

export const PLAYER_STATES = [
  "invited",
  "joined",
  "declined",
  "left",
  "removed",
  "playing",
  "out",
  "dropped",
] as const;

export const gamePlayers = sqliteTable(
  "game_players",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    seat: integer("seat"),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    inviteEmail: text("invite_email"),
    state: text("state", { enum: PLAYER_STATES }).notNull(),
    outReason: text("out_reason", {
      enum: ["eliminated", "resigned", "timed_out", "declined", "cancelled"],
    }),
    joinedVia: text("joined_via", {
      enum: ["creator", "added", "invitation", "email_invite", "join_link"],
    }),
    delivery: text("delivery", { enum: ["normal", "hidden", "inert"] })
      .notNull()
      .default("normal"),
    removedAt: integer("removed_at"),
    joinedAt: integer("joined_at"),
    toAct: integer("to_act").notNull().default(0),
    toActSince: integer("to_act_since"),
    actedOnce: integer("acted_once").notNull().default(0),
    rank: integer("rank"),
    score: integer("score"),
    lastSeenVersion: integer("last_seen_version").notNull().default(0),
    lastNudgedAt: integer("last_nudged_at"),
    timeoutRemindersSent: integer("timeout_reminders_sent").notNull().default(0),
  },
  (table) => [
    // 04: unique where not null. SQLite treats NULLs as distinct in a unique index, so plain
    // indexes mean exactly that, and they also serve every lookup by game_id.
    uniqueIndex("game_players_game_user").on(table.gameId, table.userId),
    uniqueIndex("game_players_game_seat").on(table.gameId, table.seat),
    index("game_players_user_to_act").on(table.userId, table.toAct),
    index("game_players_user_state").on(table.userId, table.state),
    index("game_players_invite_email").on(table.inviteEmail),
  ],
);

export const gameActions = sqliteTable(
  "game_actions",
  {
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    seat: integer("seat").notNull(),
    kind: text("kind", { enum: ["action", "resign", "timeout", "decline"] }).notNull(),
    /** SECRET: the module action as submitted. */
    action: text("action"),
    record: text("record").notNull(),
    describe: text("describe").notNull(),
    /** SECRET: random draws consumed. */
    rng: text("rng"),
    via: text("via", { enum: ["app", "token", "system"] })
      .notNull()
      .default("app"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.gameId, table.seq] })],
);

export const gameResources = sqliteTable(
  "game_resources",
  {
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    resourceId: text("resource_id").notNull(),
    version: integer("version"),
  },
  (table) => [
    primaryKey({ columns: [table.gameId, table.kind, table.resourceId] }),
    index("game_resources_resource_id").on(table.resourceId),
  ],
);

export const pastOpponents = sqliteTable(
  "past_opponents",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    otherId: text("other_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastFinishedAt: integer("last_finished_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.otherId] }),
    index("past_opponents_recent").on(table.userId, table.lastFinishedAt),
    // Deleting a user cascades through other_id; blocks delete both directions (04).
    index("past_opponents_other_id").on(table.otherId),
  ],
);

export const joinLinks = sqliteTable("join_links", {
  gameId: text("game_id")
    .primaryKey()
    .references(() => games.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const invites = sqliteTable(
  "invites",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `emailId` (HMAC, 09 §1.1) of the normalised address; no raw address is stored. */
    emailHash: text("email_hash").notNull(),
    sentAt: integer("sent_at"),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    index("invites_game_id").on(table.gameId),
    index("invites_inviter_id").on(table.inviterId),
    index("invites_email_hash").on(table.emailHash),
  ],
);

export const emailSuppressions = sqliteTable("email_suppressions", {
  emailHash: text("email_hash").primaryKey(),
  reason: text("reason", { enum: ["unsubscribed", "bounced", "complained"] }).notNull(),
  createdAt: integer("created_at").notNull(),
});

export const blocks = sqliteTable(
  "blocks",
  {
    blockerId: text("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.blockerId, table.blockedId] }),
    index("blocks_blocked_id").on(table.blockedId),
  ],
);

export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: integer("created_at").notNull(),
    lastSuccessAt: integer("last_success_at"),
  },
  (table) => [
    index("push_subscriptions_user_id").on(table.userId),
    index("push_subscriptions_session_id").on(table.sessionId),
  ],
);

/**
 * A child profile's one live pairing code (06 §9.4), stored only as its HMAC; a new code replaces
 * the row.
 */
export const pairingCodes = sqliteTable(
  "pairing_codes",
  {
    childId: text("child_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    index("pairing_codes_expires_at").on(table.expiresAt),
    // The cascade from the adult who made it: the partial index can't serve it (A32-P-4).
    index("pairing_codes_created_by").on(table.createdBy),
  ],
);

/** A household link between two adults (06 §9.6): one row per pair, `user_a < user_b`. */
export const householdLinks = sqliteTable(
  "household_links",
  {
    userA: text("user_a")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userB: text("user_b")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userA, table.userB] }),
    index("household_links_user_b").on(table.userB),
    check("household_links_ordered", sql`${table.userA} < ${table.userB}`),
  ],
);

/** A child its managing adult lets play through the link with `other_user_id` (06 §9.6). */
export const householdLinkChildren = sqliteTable(
  "household_link_children",
  {
    childId: text("child_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    otherUserId: text("other_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.childId, table.otherUserId] }),
    index("household_link_children_other_user_id").on(table.otherUserId),
  ],
);

/**
 * A household link request (06 §9.6), keyed by what was typed (`target_email_hash`) or picked
 * (`target_user_id` with no hash), never by whom an address resolves to (Q3).
 */
export const householdRequests = sqliteTable(
  "household_requests",
  {
    id: text("id").primaryKey(),
    requesterId: text("requester_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    targetUserId: text("target_user_id").references(() => users.id, { onDelete: "set null" }),
    /** The typed address's `emailId` (09 §1.1); NULL exactly for a pick. */
    targetEmailHash: text("target_email_hash"),
    /** The typed address, shown only to the requester while the request lives. */
    inviteEmail: text("invite_email"),
    delivery: text("delivery", { enum: ["normal", "inert"] })
      .notNull()
      .default("normal"),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("household_requests_typed")
      .on(table.requesterId, table.targetEmailHash)
      .where(sql`${table.targetEmailHash} IS NOT NULL`),
    uniqueIndex("household_requests_picked")
      .on(table.requesterId, table.targetUserId)
      .where(sql`${table.targetEmailHash} IS NULL`),
    // Lookups and the cascade by requester alone: the partial unique indexes can't serve them,
    // since SQLite uses a partial index only when the query implies its condition (A32-P-4).
    index("household_requests_requester_id").on(table.requesterId),
    index("household_requests_target_user_id").on(table.targetUserId),
    index("household_requests_target_email_hash").on(table.targetEmailHash),
    index("household_requests_expires_at").on(table.expiresAt),
  ],
);

/**
 * Problem reports and ideas people send from the app (04 `feedback`, alpha A28). Written only by
 * `POST /api/v1/feedback`; no API route reads it, the operator's export does (09 §1.2).
 */
export const feedback = sqliteTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["bug", "idea"] }).notNull(),
    text: text("text").notNull(),
    screen: text("screen"),
    appVersion: text("app_version"),
    userAgent: text("user_agent"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("feedback_user_id").on(table.userId),
    index("feedback_created_at").on(table.createdAt),
  ],
);

export const dictionaries = sqliteTable(
  "dictionaries",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["upload", "operator"] }).notNull(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    language: text("language").notNull(),
    alphabet: text("alphabet").notNull(),
    wordCount: integer("word_count").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    /** Server-generated `BlobStore` key; never returned by any API. */
    blobKey: text("blob_key").notNull(),
    rightsAttestedAt: integer("rights_attested_at"),
    createdAt: integer("created_at").notNull(),
    deletedAt: integer("deleted_at"),
    purgedAt: integer("purged_at"),
  },
  (table) => [index("dictionaries_owner_id").on(table.ownerId)],
);

export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.key, table.windowStart] }),
    index("rate_limits_window_start").on(table.windowStart),
  ],
);

export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** JSON array of scopes (06 §8). */
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (table) => [
    index("api_tokens_user_id").on(table.userId),
    index("api_tokens_created_by").on(table.createdBy),
  ],
);

export const adminAudit = sqliteTable(
  "admin_audit",
  {
    id: text("id").primaryKey(),
    /** The admin's `emailId`; deliberately not a foreign key (04). */
    actorKey: text("actor_key").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    tokenId: text("token_id").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    detail: text("detail"),
    requestId: text("request_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("admin_audit_created_at").on(table.createdAt),
    index("admin_audit_actor_user_id").on(table.actorUserId),
  ],
);

export const AUTH_EVENT_TYPES = [
  "otp_requested",
  "otp_failed",
  "signed_in",
  "signed_out_all",
  "display_name_changed",
  "under_age_exit",
  "account_deleted",
  "token_created",
  "token_revoked",
  "token_rejected",
  "agent_created",
  "agent_deleted",
  // Child profiles (06 §9.11), with the adult's id except `child_paired` (the child's, with the
  // IP hash); A35 adds the rest of the list.
  "child_created",
  "child_deleted",
  "child_pairing_code_created",
  "child_paired",
  "child_device_signed_out",
] as const;

export const authEvents = sqliteTable(
  "auth_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    type: text("type", { enum: AUTH_EVENT_TYPES }).notNull(),
    ipHash: text("ip_hash"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("auth_events_user_id").on(table.userId),
    index("auth_events_created_at").on(table.createdAt),
  ],
);
