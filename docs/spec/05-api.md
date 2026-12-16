# 05 — API

The product is **API first** (03 §1 principle 6): every capability is an endpoint here, and the web
app, the MCP server (02 §9.4) and anyone else's tools are clients of the same API.

## Versioning, schemas and the OpenAPI document

- Everything lives under **`/api/v1`**. `GET /api/health` also answers unversioned (for load
  balancers and Docker health checks); everything else, including the WebSocket, is under
  `/api/v1`. Paths in this document are written in full.
- **One schema per endpoint.** Each route's request, response and error shapes are Zod schemas in
  `@your-move/shared` (the client-facing types a game client also needs — `GameEnvelope`,
  `SubmitResult` and friends — are Zod schemas defined in `@your-move/sdk`, which the server
  registers as they are, 02 §7.4), registered through `@hono/zod-openapi`. Because the server
  registers the SDK's own schemas, the types generated for `@your-move/api-client` are structurally
  identical to the SDK's; a type-level test asserts the two are mutually assignable. They drive request validation (unknown fields rejected with
  `.strict()`), response typing, the generated **OpenAPI 3.1** document served at
  `GET /api/v1/openapi.json` (**public**), and the generated typed client `@your-move/api-client`
  (`openapi-typescript` + `openapi-fetch`, 11 §3). Each operation carries an `x-scope` extension
  (§Token scopes). There is **no rendered docs page in v1**: common renderers need inline styles
  that the CSP forbids (08 §3); developers load `openapi.json` into a viewer of their choice.
  Game-specific payloads appear in the document as `unknown` with a pointer to the installed game's
  own schemas, published per game type at `GET /api/v1/games/types/:type/schemas` (**public**;
  JSON Schema generated from the module's Zod schemas), and its rules at
  `GET /api/v1/games/types/:type/rules?version=` (**public**; the manifest's Markdown, 02 §7.2;
  latest rules version by default).
- **The document is never generated at startup**: that takes tens of milliseconds of CPU, for
  something most processes are never asked for. The Node server generates it from its routes at the
  first request for it and keeps it. On Workers one request may not take that long (09 §3), so the
  Worker bundles the committed document, `packages/api-client/openapi/v1.json`, and fills in its
  title. `APP_NAME`, in the title, is the only configuration in the document. It stays true to the
  routes because CI regenerates the committed file and fails on any difference (11 §3), and a test
  compares what the Worker serves, byte for byte, with what its own routes generate.
- The Admin API (§Admin API) has its own document, `GET /api/v1/admin/openapi.json`, served only to
  admins; it is never part of the public document.
- **Compatibility within v1 is additive only**: new endpoints, new optional request fields, new
  response fields, new error codes on existing statuses, new enum values in responses (clients
  must tolerate unknown values). Anything else — removing or renaming a field or endpoint, making
  an optional input required, changing a type or a status — is a **breaking change** and goes to
  `/api/v2`, which runs alongside v1 for at least 6 months. Endpoints scheduled for removal send
  `Deprecation` (RFC 9745) and `Sunset` (RFC 8594) headers and are listed in the changelog.
- A CI check compares the generated OpenAPI document with the one on the target branch and fails
  on a breaking change within v1 (`oasdiff breaking`, 11 §9); `oasdiff-levels.txt` lowers
  `response-property-enum-value-added` to info, since new enum values in responses are additive
  (above).
- **Contract tests**: one API test suite, written against `@your-move/api-client`, runs against
  both the Node build and the Worker build (Miniflare) in CI (11 §4).

## Conventions

- Auth: session cookie (06 §4) **or** an API token sent as `Authorization: Bearer ym_pat_…`
  (06 §8). Endpoints are authenticated unless marked **public**. Which credential each route
  accepts — public, session only, or a token with a given scope — is defined once, in
  §Token scopes, and anything not listed there is **denied** (deny by default).
- A request carrying both a cookie and a bearer token is rejected (`400 BAD_REQUEST`). Tokens are
  accepted **only** in the `Authorization` header: never in a query string, cookie or WebSocket.
  The `Authorization` header is never logged, by the app or at the edge (09 §5).
- **No CORS in v1**: the API sends no `Access-Control-Allow-*` headers, so browsers on other origins
  can't call it; scripts, CLIs and the MCP server (which aren't browsers) use tokens.
- State-changing requests (`POST`/`PATCH`/`DELETE`) **authenticated by cookie** MUST carry an
  `Origin` header equal to `PUBLIC_URL`'s origin, else `403 BAD_ORIGIN` (CSRF defence, 08).
  Any other state-changing request whose `Origin` names a different origin also gets
  `403 BAD_ORIGIN` (with no CORS no legitimate browser sends one; scripts without `Origin` are
  unaffected). Bearer-token requests are exempt from the Origin rule: browsers never attach them automatically,
  so they can't be forged cross-site. Requests **with a body** MUST be
  `Content-Type: application/json`, else `415`. Body-less `DELETE`s are allowed (Origin still
  required). Endpoints that take no input accept an empty body or `{}`.
- **Exemptions**, listed explicitly in code and nowhere else: the unsubscribe route (§Email links)
  are exempt from both rules; the dictionary upload route (§Dictionaries) is exempt from the JSON
  rule only (Origin still required).
- Request body limit: 16 kB, except the dictionary upload route (8 MB, streamed). Larger → `413`.
- Errors: `{"error": {"code": "SOME_CODE", "message": "Human readable", "detail"?: ...}}` with an
  appropriate status (§Errors). `message` is for display; clients branch on `code`.
- All list endpoints return at most 100 items with cursor pagination (`?cursor=`) where needed.
- Responses set `Cache-Control: no-store`.

## Auth & account

| Method | Path | Body | Result |
|---|---|---|---|
| POST | `/api/v1/auth/otp/request` **public** | `{ email }` | `202 {}` — always identical regardless of whether the email is known, rate-limited, or suppressed. Rate limiting is reported only when the *IP* is limited (`429 RATE_LIMITED`), never per email. |
| POST | `/api/v1/auth/otp/verify` **public** | `{ email, code }` | `200 { user, needsOnboarding }` + `Set-Cookie`. `needsOnboarding` is true until a display name is set and the age confirmation given for the current `MIN_AGE` (06 §5). Errors: `400 INVALID_CODE` (wrong, expired, consumed or unknown — indistinguishable), `429 RATE_LIMITED`. |
| POST | `/api/v1/auth/pair` **public** | `{ code }` | Child profiles (06 §9.4; `404` with `CHILD_PROFILES` off). Redeems a pairing code: `200 { user: { id, kind: "child", displayName }, needsOnboarding }` + `Set-Cookie` with a child session (`needsOnboarding` as `otp/verify`'s, false here: a paused child isn't eligible); any session the request carried is deleted in the same batch, and the managing adult is emailed a notice naming no child (06 §9.4). `code`: 10 Crockford base32 characters after removing spaces and dashes, case-insensitive (`O` read as `0`, `I` and `L` as `1`); anything else `400 BAD_REQUEST`. Errors: `400 INVALID_CODE` (wrong, expired, used, or the child not eligible, 06 §9.4 — indistinguishable, the same batch for every well-formed code), `429 RATE_LIMITED` (per IP bucket, every well-formed code counted). Origin rule as for any state-changing request; a request carrying an `Authorization` header is `400 BAD_REQUEST` |
| POST | `/api/v1/auth/logout` | `{}` | `204`, clears cookie, deletes session |
| POST | `/api/v1/auth/logout-all` | `{ revokeTokens?: boolean, signOutChildren?: boolean }` | `204`, deletes all of the user's sessions; with `revokeTokens: true` (the app offers it, checked by default) also revokes every API token of the user and their AI accounts; with `signOutChildren: true` (offered, checked by default, to an adult who manages child profiles, 06 §9.9) also deletes every session and live pairing code of their child profiles, writing `child_device_signed_out`, whatever `CHILD_PROFILES` says (it only restricts, like the devices routes kept with the setting off, 06 §9.1; alpha A34) |
| GET | `/api/v1/me` | | `200 { id, kind, email, displayName, settings, ageAttested, needsOnboarding, isAdmin, adultAttested?, adultName?, managesChildren? }` or `401` (`kind` is `agent` and `email` null for an AI account's token; `kind` is `child` and `email` null for a child profile's session, with `adultName` its managing adult's display name, 06 §9; `adultAttested`, sent only with `CHILD_PROFILES` on, is true while the account's adult confirmation covers the current `ADULT_AGE`; `managesChildren: true`, present only when true, whatever the setting, for an adult who manages a child profile, so the app shows Settings › Household, 06 §9.1; `isAdmin` lets the client show admin links, it grants nothing). `needsOnboarding` is true until onboarding is complete, and again for a re-prompted user after a `MIN_AGE` rise (06 §5). A child profile confirms no age: its `needsOnboarding` is its pause, derived from its managing adult (06 §9.5), its `ageAttested` always `true` (there is nothing for it to confirm, so no client asks a child its age or offers it the under-age exit), its `adultAttested` false, and its `settings` show `whoCanAddMe: "nobody"` and `emailNudges: false` (04 `users.settings`) and, for a child profile only, `notifications`: whether its managing adult lets its devices receive push notifications (06 §9.10), so the child's app shows its Notifications section only then (07 §1; alpha A34) |
| PATCH | `/api/v1/me` | `{ displayName?, settings?, ageAttested?: true, adultAttested?: true }` | `200` user. `adultAttested: true` (only with `CHILD_PROFILES` on, else `400 BAD_REQUEST`; an onboarded human only, `403 ONBOARDING_REQUIRED` otherwise) records the time and the `ADULT_AGE` in force (06 §9.2). A child profile's session may send only `settings.theme`; any other known field is `403 CHILD_NOT_ALLOWED` (06 §9.5), after the strict schema has refused unknown ones with `400 BAD_REQUEST`. `settings` accepts only known keys (`emailNudges`, `theme` — `"system"`, `"light"` or `"dark"`, default `"system"`, 07 §5 — and `whoCanAddMe`; the alpha accepts `emailNudges` (A6) and `theme` (A9), M4 the rest), each optional, and changes only the keys given; `emailNudges: true` for an account without an address is `400 BAD_REQUEST`. `ageAttested: true` records the confirmation's time and the `MIN_AGE` in force (04 `users.age_attested_*`), or changes nothing while the current `MIN_AGE` is already confirmed; the name and the confirmation may come together or apart, and the request that leaves both done completes onboarding: it sets `onboarded_at` and claims email-invite seats (06 §5, §6.4). A re-prompted user sends `ageAttested: true` alone (alpha A21). `settings.emailNudges: true` is `403 ONBOARDING_REQUIRED` while onboarding isn't done as the request leaves it: turning nudges on lifts the address's own `unsubscribed` suppression, which the under-age exit writes (alpha A21 review S-1). If the account is gone when the answers are written (the under-age exit won a race), `401 UNAUTHENTICATED`, and the cookie is cleared (alpha A21 review S-2). Counts toward the per-user write limit (`429`, 08 §4; alpha A21 review S-3). Display-name changes after onboarding: at most 3 per 30 days (`429 RATE_LIMITED`), each logged (06 §5) |
| POST | `/api/v1/me/under-age` | `{}` | Only while `needsOnboarding` is true. A new account (`onboarded_at` NULL): deletes the account and its sessions at once, with no step-up code (06 §5, 04 §Account deletion), suppresses invite emails to the address and makes its email seats `inert`. A re-prompted account (onboarded, after a `MIN_AGE` rise): signs out this session only and deletes nothing (deletion needs the step-up flow below). `204`, clears cookie; `409 WRONG_STATUS` when `needsOnboarding` is false; counts toward the per-user write limit (`429`, 08 §4; alpha A21 review S-3) |
| POST | `/api/v1/me/delete/otp` | `{}` | `202` — emails a `delete_account`-purpose code (06 §7) |
| DELETE | `/api/v1/me` | `{ code }` | `204` if the code is a valid `delete_account` code; else `400 INVALID_CODE` |
| GET | `/api/v1/me/sessions` | | list of `{ id, createdAt, lastSeenAt, userAgent, current }` |
| DELETE | `/api/v1/me/sessions/:id` | (none) | `204`; `404` if not one of the viewer's sessions |

## Games (framework — 02)

Game-specific payloads (`options`, `action`, `view`, `record`, `preview`) are defined by each game
module (games/*.md) and validated by the module's schemas; everything else here is common to all
games.

### Common types
```ts
Text = (string | { seat: number })[]          // rendered with current names; "You" for yourSeat (02 §5)

GameEnvelope = {
  id, gameType, gameVersion, options, status: "lobby" | "active" | "finished" | "declined" | "cancelled" | "expired",
  version,                                   // optimistic-concurrency version
  endReason: string | null,                  // module result().endReason, or "declined" / "cancelled" / "expired"
  turnTimeoutDays, seatOrder: "join" | "random",
  aiAssistance: "off" | "allowed",           // 02 §9.3; fixed at creation
  seats?: number,                            // the seat count: in the lobby, how many it waits for (alpha A18); always sent, optional for older servers
  available: boolean,                        // false for an orphaned game whose engine is gone (02 §7.3)
  resources: [{ kind, id, name, distribution?, uploadedBy?: string,
                downloadUrl?: string /* public distribution only: versioned, hashed (words §9.4) */ }],  // never blob keys or hashes
  players: [{ playerId?: string /* game_players.id; creator only, lobby only (for remove-seat) */,
              seat: number | null /* null in lobby */, userId: string | null, displayName: string | null,
              kind: "human" | "agent", aiOwnerName?: string /* agents: the owner's display name, shown as "<owner>'s AI" (02 §9.2) */,
              invitedAs?: string /* creator only, while state is "invited": the address they typed, or the picked past opponent's name */,
              state: "invited" | "joined" | "declined" | "left" | "removed" | "playing" | "out",
              outReason?: "eliminated" | "resigned" | "timed_out" | "declined" | "cancelled", rank?: number, score?: number,
              deadline?: number /* when this seat times out, if in toAct */, isYou: boolean, isCreator: boolean }],
  yourSeat: number | null, toAct: number[], yourTurn: boolean,
  yourInvitation: "normal" | "hidden" | null, // you hold an `invited` seat in a `lobby` (accept/decline); null once the lobby ended; hidden ones never badge
  joinLink?: { active: boolean, expiresAt: number | null },  // creator only, lobby only; the URL is shown only on create/rotate
  canAddPlayers?: { userId, displayName }[], // creator only, finished games (`[]` when there is no one, and when you never acted yourself, since a pair needs both to have acted): link joiners (`joined_via = join_link`) who acted, whose account still exists and who aren't yet your past opponents, in seat order — blocked, suspended and pending-deletion ones are still listed so the prompt reveals nothing; add-player is a no-op for them (02 §4, alpha A19)
  rematch?: { gameId: string, you: "joined" | "invited" | "none" } | null, // finished games only (whose only viewers are their players), null until one exists or while the linked one has ended unplayed (it may then be replaced): the game's rematch (POST …/rematch) and your place in it — a joined or seated row, an invitation in its still-open lobby, or neither (alpha A15); an `inert` invitation is `none`, like every row that gives no access (Q29, alpha A23)
  createdAt, lastActionAt
}
GameSummary = { id, gameType, status, endReason, aiAssistance, yourTurn, yourInvitation /* as in the envelope */, players (as in the envelope),
  summary: { headline: Text, scores? },     // module summary(state, yourSeat) while active; the stored final summary after start;
                                            // in the lobby a framework Text, e.g. "Waiting for 2 players"
  lastAction: { describe: Text, byYou: boolean } | null,
  lastActionAt, unread: boolean /* always false for a hidden invitation */, version }
```

**Who sees what in `players[]`.** In the lobby: rows in `invited`, `joined`, `declined`, `left` and
`removed`. **Any row that has never been `joined` (`joined_at` NULL) has `displayName: null` and
`userId: null` for everyone, in every state** — invited, declined or removed alike — so neither a
removal nor a decline reveals whether a typed address has an account (Q3). While the row is
`invited`, the creator also sees `invitedAs`: the address they typed, or the name of a past
opponent they picked by `userId` (which they already know). Once the row is `declined` or
`removed`, `invitedAs` is absent for every kind of row and the creator sees only the state, like
other members ("Invited", "Declined", "Removed"); the typed address has been cleared (06 §6.5). `normal`, `hidden` and `inert`
invitations look identical (Q3, 04). Link joiners (and the join lookup) see only `joined` rows.
After start: only seated players. A player's envelope never contains an email other than the
creator's own typed `invitedAs` values. `kind` and `aiOwnerName` are shown for every row that is
shown at all (AI accounts are always seated by their owner at creation, so they are never
anonymous rows).

### `GET /api/v1/games`
The viewer's games (membership as in 04), newest activity first: all `lobby`/`active`; `finished`
from the last 90 days; `declined`/`cancelled`/`expired` from the last 7 days. Cursor-paginated
(`?cursor=`, 50 per page; `nextCursor`). **Hidden invitations are excluded by default.** Filters:
`?status=`, `?gameType=`, `?invitations=true` (normal invitations), `?invitations=hidden` (the
collapsed *Hidden invitations*, 06 §6.7); both list only invitations whose lobby is still open.
`403 ONBOARDING_REQUIRED` until onboarding is complete.

### `POST /api/v1/games`
```ts
{
  gameType: string,
  options?: unknown,               // module input, see "Remembered options" below
  seats?: number,                  // default: max if min = max, else min; must be within players(options)
  turnTimeoutDays?: number,        // integer 1–30; default module defaultTurnTimeoutDays(options)
  seatOrder?: "join" | "random",   // default "join"
  aiAssistance?: "off" | "allowed", // default "off" if any seat is open or ≥ 2 humans, else "allowed" (02 §4); immutable
  agents?: string[],               // ids of the creator's own AI accounts to seat (02 §9.2); auto-joined
  invitees: ({ email: string } | { userId: string })[],   // humans; agents + invitees ≤ seats-1; userId must be a past opponent
                                   // a token (scope games:create) may name only past opponents by userId and own agents —
                                   // never an email invitee (403 NOT_ALLOWED)
  joinLink?: boolean               // create a join link for remaining open seats
}
```

**Email invitees never reveal whether an address has an account** (06 §6.1, Q3). Every valid email
gets a seat and the response is the same whether the address belongs to an onboarded user (who gets
an invitation), to nobody or to an un-onboarded account (email-invite seat), is on the suppression
list or over an invite cap (seat created, no email sent), belongs to someone with a block in either
direction with the creator or another invitee (an `inert` seat that is never delivered), or belongs
to a user already added in the same request, by `userId` or another address (an `inert` email-only
seat with `user_id` NULL). The work done and the response time are the same in every case (06 §3.2
approach: same reads and writes, emails sent via `waitUntil`). Per-pair limits count an email
invitee by its `emailId` (the HMAC of the typed address), never by the user it resolves to (06 §6.7).

**Child profiles** (06 §9.7). In a request whose creator or picks include a child profile, a child
or linked adult is picked without a past-opponent pair: every child among the creator and the
picks must be allowed (06 §9.6) with every other human among them, and every adult the creator
picks must be the creator's past opponent, linked with the creator's household (the creator, or a
child creator's managing adult), or the managing adult of a child in the request. Every pick is an
invitation (no auto-join, no start at creation), and the game type must declare
`freeText: false` and be marked `childProfiles: true` by the instance config (02 §7.2). Invitations to a child are never `hidden` and aren't counted toward
the inbound cap. The checks run in three steps (06 §9.7 rule 1): first each pick against the
creator (can be picked, allowed with the creator where either is a child, and the adult-pick rule),
then the token refusal and `CHILD_RESTRICTED`, and only then allowed() among the invitees
themselves. These rules apply whenever a child is
in the game, whatever `CHILD_PROFILES` says; with it off, a child can't be picked. A request
without a child is judged exactly as below.

**Past opponents by `userId`** (alpha A12). A `userId` invitee must be one the creator can pick: a
past opponent with no block in either direction, an onboarded human, not suspended or being deleted
(the same rule as `GET /api/v1/players/recent`); anything else is `INVALID_INVITEES`, the same
answer for every reason. Picked invitees are seated before typed addresses, whatever their order
in the request, so a typed address never changes how a picked one is seated: an address that
resolves to a picked user gets the `inert` email-only seat above, and one whose user has a block
with a picked invitee an `inert` seat. A picked past opponent is `joined` at once (`joined_via =
added`), or gets an invitation when the request picks two or more past opponents (Q29, alpha A23:
then no pick's state depends on a block between the picks), when AI assistance is allowed or when
their stored `whoCanAddMe` is `nobody` (02 §4, 06 §6.2; the Settings choice is M4's). When every seat is then
`joined`, the game starts in the creator's start transition from version 0, right after the insert
(03 §5.2); if a transition by an added player (a decline) wins that race, the game stays as that
transition left it and the `201` shows it so; a start that fails for any other reason is logged
by error class and the `201` shows the stored lobby, which the creator can start. Picked invitees count toward the per-pair limits
by (creator, `userId`) and never toward the email-invitee or inbound caps.

| Case | Response |
|---|---|
| Created | `201 { game: GameEnvelope, joinLinkUrl?: string }` — `active` immediately if every seat is filled by auto-joined past opponents and/or the creator's own AI accounts (no join link requested, and no AI rule in 02 §4 preventing auto-start), else `lobby` |
| Unknown/disabled `gameType` | `400 UNKNOWN_GAME` |
| `resolveOptions` fails (incl. a resource the creator may not use, 02 §2.1 rule 7) | `400 INVALID_OPTIONS { detail: { code, detail? } }` with the module code, e.g. `UNKNOWN_DICTIONARY`, `INCOMPATIBLE_DICTIONARY` |
| `seats` outside `players(options)` | `400 INVALID_SEAT_COUNT` |
| `turnTimeoutDays` not an integer 1–30 | `400 INVALID_TIMEOUT` |
| `validateStart(options, seats)` fails | `409 INVALID_SEATS { detail: { code, detail? } }` — nothing created |
| More invitees than `seats - 1`, **literal** duplicates (the same normalised address twice, or the same `userId` twice), an invalid address, or a `userId` that isn't a past opponent or has a block in either direction with the creator (a block between invitees, or with a member, silently gives the later invitee an `inert` seat, 06 §6.1) | `400 INVALID_INVITEES` |
| The creator's own email or id | `400 CANNOT_PLAY_SELF` |
| An `agents` id that isn't one of the creator's own AI accounts, or an AI account's id or address given as an invitee | `400 INVALID_INVITEES` |
| A game with a child (the creator or a pick is a child profile, 06 §9.7), step 1: a pick can't be picked (06 §9.6), a pick and the creator aren't allowed together where either is a child, or a picked adult isn't the creator's past opponent, linked with the creator's household or a picked child's managing adult | `400 INVALID_INVITEES`, as any pick that can't be picked |
| Step 2: a token request that picks a child profile | `403 NOT_ALLOWED` |
| Step 2: a game with a child of a game type that can't seat a child (02 §7.2), or with a typed address, a join link, an AI seat or `aiAssistance: "allowed"` (06 §9.7 rule 2) | `400 CHILD_RESTRICTED { detail: "gameType" \| "emailInvitees" \| "joinLink" \| "agents" \| "aiAssistance" }`, the first that applies in that order — nothing created |
| Step 3: two invitees, one of them a child, aren't allowed together (06 §9.6) | `400 INVALID_INVITEES` |
| AI seats in a game type with hidden information while another human seat is possible (02 §4) | `400 AI_SEATS_NOT_ALLOWED` |
| The caller is an AI account's token (agents can't create games, 02 §9.2) | `403 AGENT_NOT_ALLOWED` |
| A token request with an email invitee | `403 NOT_ALLOWED` |
| Creator has too many `lobby`/`active` games they created (per pair > 5, total > 50) — counts only games the **creator** created; a pair is (creator, `userId`) for picked invitees and (creator, `emailId`) for every typed address, whatever it resolves to. A (creator, `userId`) pair counts the games in which that user has joined or holds an invitation picked by `userId` (`invited` with no typed address). A row added by a typed address counts only by its `emailId`, even when it resolves to that user, unless it was joined (the person's own accept, a residual 06's privacy note already accepts): it is not counted when it loses its address while the game is live, dropped at a start or declined in a lobby that stays open, because it keeps its `user_id` and counting it would tie the address to the account (Q3, alpha A12 review S2-1). Accepted undercount: a picked invitation declined in a lobby that stays open stops counting toward the pair; the daily pair limit (06 §6.7) still bounds it. An explicit pick marker (M4) would let every picked row count | `409 TOO_MANY_GAMES` |
| More email invitees than allowed (per user, 08 §4; counted for every email, whatever it turns out to be) | `429 RATE_LIMITED` — nothing created |
| Onboarding incomplete | `403 ONBOARDING_REQUIRED` |
| Other rate limits (06 §6) | `429 RATE_LIMITED` |

**Remembered options.** On success the input options are stored as
`users.settings.lastOptions[gameType]` and `lastGameType`, without any top-level key ending in
`Version` (a version key of resolved options, 02 §2.1 rule 10, which a module ignores anyway). On create, omitted top-level option keys
are filled from `lastOptions[gameType]` (shallow merge: request keys win). If `resolveOptions`
rejects the merged input, the server retries once with the request input alone (module defaults for
the rest); only if that fails too is `INVALID_OPTIONS` returned, so a since-deleted upload or
disabled ruleset in the remembered choices never breaks game creation.

**Invite emails** (alpha A17). An email-invite seat's address is sent the invite email (06 §6.3)
in the background after the response, unless it is suppressed or over an invite cap (06 §6.6);
the seat is claimed when someone completes onboarding with that address (06 §6.4) and is then an
invitation like any other. The message is built, the invite-email counters written and the one
background task scheduled for **every** typed address, whatever it turns out to be, so neither the
response nor the work before it says which addresses were mailed (Q3). Clients tell the creator
that the person will be invited by email, or in their game list if they already play, without
saying which (07 §1.1).

### `POST /api/v1/games/:id/rematch`
Alpha A15. No input (an empty body or `{}`). A player of a finished game asks for a game with the
same setup and the same people; the other players see it on the finished screen as "Accept
rematch" or "Go to rematch" (07 §1).

- **Who.** Only a player who held a seat in the game, and only once it is `finished`. Anyone else
  gets `404 NOT_FOUND` from the same membership check, with the same reads, as
  `GET /api/v1/games/:id` gives a non-member (04 §Membership): a finished game's only members are
  its seated players. A member of a game in any other status (`lobby`, `active`, or ended
  `declined`, `cancelled` or `expired`) gets `409 WRONG_STATUS`.
- **Who is carried over.** Every other seated player who acted at least once in the game and whose
  account still exists. A deleted account's row has no user (04 §Account deletion); a seat that
  never acted (out as `declined`, or resigned or timed out before a first action) never became
  anyone's past opponent (04 `past_opponents`), so neither is picked. Both are visible to every
  player already: "Deleted player" on the finished screen, and who acted in the public history.
  The rematch has one seat per person carried over plus the caller. If that is fewer than the
  module's `players(options).min`, the answer is `409 REMATCH_UNAVAILABLE` and nothing is created
  or counted beyond the write limit; the screen then suggests a new game (07 §1).
- **Creating it** goes through exactly the path of `POST /api/v1/games`, with the caller as
  creator, as if they had sent: the finished game's `gameType`; its stored `options` as the option
  input, resolved again by the module's current version against the caller's own resources (02
  §2.1 rule 10), so options that no longer resolve (a ruleset the operator has since disabled, a
  word list that was deleted or is another player's upload) are `400 INVALID_OPTIONS` with the
  module's code; `seats` as above; its `turnTimeoutDays`, `seatOrder` and `aiAssistance`; and as
  `invitees`, `{ userId }` for each person carried over, listed in their old seat order. Every rule
  of that path applies unchanged: the past-opponent and block checks (`400 INVALID_INVITEES` if any
  of them can't be picked, the same answer for every reason, e.g. a link joiner never added,
  someone suspended or being deleted, or a block either way), `whoCanAddMe`, the live-game caps and
  daily limits (`409 TOO_MANY_GAMES`, `429 RATE_LIMITED`), `validateStart`, and, when a single
  person is carried over (a two-player game), the start at creation and the "added you" push
  (worded "<creator> wants a rematch.", 03 §7), except in a game with a child, where everyone
  carried over is invited, gets the generic invitation push, and the rematch starts once all have
  accepted (06 §9.7 rule 3); with two or more carried over every one of them is
  invited (Q29, 06 §6.1), gets the generic invitation push instead, and the rematch starts once
  they have all accepted. Seats follow the normal
  rules (02 §4): in `join` order the caller sits first and the others in the order they accept (as
  listed when a single person is carried over); nothing copies who
  sat where. Two differences only: the caller's remembered options are neither merged in nor
  updated (they chose nothing), and the insert is the conditional one of 04 `rematch_game_id`.
  `201 { game }`, as Created.
- **A finished game has one rematch at a time.** While its linked rematch is live or was played,
  every later call by one of its players answers `200 { game }` with that rematch, and so does a
  call that lost the race to create it, whatever its own creation would have answered (a limit,
  say): the caller's envelope as it is if they hold a joined or seated row in it; or, if they hold
  an invitation in it (`normal` or `hidden`), after accepting it exactly as `POST …/accept` does
  (a lobby that ends meanwhile is `409 WRONG_STATUS`; a lost race is retried server-side up to 3
  times, and only a request that keeps losing gets `409 STALE_GAME`). A player
  who isn't a member of the rematch — they declined or left it, were removed, their invitation was
  dropped at its start, or their row is `inert` — gets `404 NOT_FOUND`: they aren't added again,
  and nothing of a game they may not see is returned (a lobby decline answers `204` for the same
  reason). They can still start a new game from the list.
- **A rematch that never got going may be replaced.** Once the linked rematch has **ended
  unplayed** — any `declined` ending (02 §2.1 rule 9: a seat refused before its first action, whatever others did), or `cancelled` or `expired` with no action logged (`action_count = 0`) — except an operator's cancel (`end_reason = operator_cancelled`), which is never unplayed (04 `rematch_game_id`); a lobby past its expiry included (the call
  expires it first, 02 §4 lazy expiry) — the finished game shows `rematch: null` again, and the
  next call creates a new rematch exactly as the first did, replacing the link. A rematch still in
  its lobby, active or finished, one cancelled or expired after an action, and one an operator
  cancelled are never replaced. If the call's guarded insert writes nothing and no live rematch is
  linked either (the one that beat it already ended unplayed), it tries once more; a call that
  still finds nothing gets `409 STALE_GAME`.
- Linking the rematch is not a transition of the finished game: its `version` doesn't change and
  no realtime event is sent, so the other players see `rematch` on their next read; until then their
  own "Rematch" press simply gets the `200`.

### `GET /api/v1/games/:id`
`200 { game: GameEnvelope, view: <module View> | null }`. `view` is `view(state, yourSeat)` while
active, null in the lobby (and for invitations), and `final_views.seats[yourSeat].view` for any
terminal status after start (`finished`; `declined` before a first action; `cancelled` by an
operator) — never the whole `final_views`. For an orphaned game (`available: false`, 02 §7.3)
`view` is null and the client shows "This game is no longer available". `404 NOT_FOUND` if the
viewer isn't a member (04 §Membership; never `403`).

### `GET /api/v1/games/:id/history`
Members only (`404` otherwise). Cursor-paginated, oldest first (`?cursor=`, 100 per page):
`{ items: [{ seq, seat, kind, record, describe: Text, via: "app" | "token" | "system", createdAt }], nextCursor }`
from `game_actions`. `via` lets every client mark AI moves (02 §9.1); `system` is a transition the
server made itself (a timeout). Never returns `action` or
`rng`. Empty for games that never started.

### `POST /api/v1/games/:id/actions`
`{ expectedVersion: number, action: <module Action> }`. Checks in order (first failure wins):

1. viewer is a member with a seat (`404 NOT_FOUND`);
2. status is `active` (`409 GAME_NOT_ACTIVE`) and the game isn't orphaned (`409 GAME_UNAVAILABLE`,
   02 §7.3);
3. `expectedVersion` matches (`409 STALE_GAME`) — before the turn check, so a stale client always
   learns it is stale;
4. viewer's seat is in `toAct` (`409 NOT_YOUR_TURN`);
5. for a bearer-token request on a **human** seat: the game's `aiAssistance` is `allowed`
   (`403 AI_NOT_ALLOWED`, 02 §9.3; also applied to resign, never to decline). The logged action
   gets `via = "token"`;
6. action schema (`400 INVALID_ACTION`);
7. for games using a `serverOnly` dictionary: the lookup budget (08 §4, 03 §10) is reserved for
   the action's worst case before the module runs (`429 RATE_LIMITED` without calling the module);
8. module `validate` (`400` with the module's `{ code, detail }`).

`200 { game, view, record, describe }`. The client refetches on `STALE_GAME` and `NOT_YOUR_TURN`.

### `POST /api/v1/games/:id/preview`
`{ action }` → `200 { preview }` or `400` module error, without committing. Only for modules that
implement `preview` (for any other game type the route answers `404 NOT_FOUND`), and only for a
full module `Action` (never free-form words). Runs checks 1, 2,
4, 6 and 7 of `/actions` — including the `serverOnly` lookup-budget reservation — then module
`preview`. It **never** runs check 5: previews are allowed to a `read` token whatever the game's
`aiAssistance` (02 §9.3). Rate-limited (it can be a dictionary oracle — 08 T22, §4); a test
asserts that preview draws on the lookup budget.

### Lifecycle transitions
All take `{ expectedVersion }` and are framework transitions (03 §5.2). Each answers
`200 { game, view }` as `GET /api/v1/games/:id` would after it, except a decline that ends the
caller's membership (a lobby decline, 04 §Membership), which answers `204`: there is nothing left
the caller may see.

| Method | Path | Who / when | Errors (besides `404`, `409 STALE_GAME`) |
|---|---|---|---|
| POST | `/api/v1/games/:id/start` | Creator, in `lobby`, with ≥ min joined → `active` (unfilled seats dropped; blocks re-checked, 02 §4: an outstanding block effect among the joined is written as its own transition, by the blocker or the creator, and the Start answers `409 STALE_GAME` with nothing of its own written; pressed again, it judges the lobby as it now is. In a game with a child, allowed() is re-checked among the joined the same way, a pair no longer allowed treated exactly as a block, and the write carries the household guard, 03 §5.2: a link, untick or block committed first makes it `409 STALE_GAME`, 06 §9.7 rule 4) | `403 NOT_ALLOWED`, `409 WRONG_STATUS`, `409 NOT_ENOUGH_PLAYERS`, `409 INVALID_SEATS` (module `validateStart`) |
| POST | `/api/v1/games/:id/accept` | Holder of a user invitation (normal or hidden), in `lobby` → `joined`. If the accepter has a block in either direction with any joined member, the invitation becomes `declined` instead, written exactly as their own decline would be (so the lobby may end `declined`, 02 §4), and the answer is `404` (alpha A23; a backstop: a block already makes the person blocked's invitations in lobbies the blocker has joined `inert`, which is the same `404` as any non-member's). Every accept is written only while no block lies between the accepter and a joined member (A23-S-4): one racing it makes the accept `409 STALE_GAME`, and the retry finds it. Every accept, like a link join, also makes `inert` the open invitations in this game of anyone the accepter has blocked, in its own transition (A23-S3-1, 06 §6.10). In a game with a child (06 §9.7 rule 4) a pair that is no longer allowed (06 §9.6) is treated exactly as a block, at the accept and at the Start alike, and the write is guarded on every pair's still being allowed (a lost guard is `409 STALE_GAME`). Every accept, and every Start, first looks for an outstanding block effect between two joined members (02 §4 step 1): if there is one, it is written as its own transition, by the blocker (their Decline) or the creator (their Remove), nothing of the caller's is written, and the answer is `409 STALE_GAME`, as after any lost race (A23-S2-3) | `403 ONBOARDING_REQUIRED`, `409 WRONG_STATUS` |
| POST | `/api/v1/games/:id/decline` | Invited or joined non-creator in `lobby`, or any `playing` player — the creator included — before their first action (02 §4: ends the game `declined` if fewer than `min` would remain, else `out_reason = declined`) | `403 NOT_ALLOWED` (the creator in `lobby`: cancel instead), `409 ALREADY_ACTED`, `409 WRONG_STATUS` |
| POST | `/api/v1/games/:id/leave` | Joined non-creator, in `lobby` | `403 NOT_ALLOWED`, `409 WRONG_STATUS` |
| POST | `/api/v1/games/:id/remove-seat` | Creator, in `lobby`: `{ expectedVersion, playerId }` → that row becomes `removed` (`removed_at` set; an email seat's address is cleared). `playerId` must be an `invited` or `joined` row of **this** game and not the creator's own. A remove never ends the lobby (02 §4), and the person removed never comes back through a join link (06 §6.8) | `403 NOT_ALLOWED`, `404` (no such row in this game, the creator's own, or a row no longer `invited` or `joined`), `409 WRONG_STATUS`, `429` |
| POST | `/api/v1/games/:id/resign` | Any `playing` player, in `active` | `409 WRONG_STATUS` |
| POST | `/api/v1/games/:id/cancel` | Creator, in `lobby` → `cancelled` (realtime only, no push) | `403 NOT_ALLOWED`, `409 WRONG_STATUS` |

Email-invite seats have no user, so they can't decline through the API; the invitee ignores the
email (the seat expires with the lobby) or unsubscribes.

### Other game endpoints
These don't take `expectedVersion`.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/v1/games/:id/join-link` | Creator, in `lobby`: create or rotate the join link → `{ url, expiresAt }` (the only time the URL is returned). A game with a child never has one: `403 NOT_ALLOWED` (06 §9.7). Onboarding-gated, a re-prompted creator included (`403 ONBOARDING_REQUIRED`, 06 §5; alpha A21 review S-5); revoking is not. Changes `join_links` only, not the game row. Counts toward the creator's join-link creations (08 §4), as a `joinLink` on create does. Errors: `403 NOT_ALLOWED`, `404` (not a member), `409 WRONG_STATUS`, `429` |
| DELETE | `/api/v1/games/:id/join-link` | Creator: revoke (body-less). Never ends the lobby (02 §4). `204`, also when there is no live link or the lobby has ended; `403 NOT_ALLOWED`, `404` (not a member), `429` (the per-user write limit) |
| POST | `/api/v1/games/:id/seen` | `{ version }` — marks activity as read (not a transition). `204` |
| POST | `/api/v1/games/:id/add-player` | Creator of a `finished` game: `{ userId }` → records creator ↔ that link joiner as past opponents, if both acted and neither has blocked the other (02 §4, 06 §6.9). Both directions, with `last_finished_at` the game's `ended_at` (a pair that already exists keeps the later of the two); not a transition, so the game's `version` is unchanged. `204`; when a block exists in either direction, or either account is suspended or being deleted, it is a silent `204` no-op (no pair is written), so the creator can't learn about any of them or tell them apart (06 §6.11); a repeat is the same `204` (idempotent). `404` if not one of `canAddPlayers`, read as the people it lists before anyone is added: a link joiner of this game who acted, while the caller is its creator and acted too. So a `userId` already added, or already a past opponent from another game, is a `204` (the pair's time moves forward), never a `404` that would tell an added pair from a blocked one. Every other caller and target is the same `404` body: not a member, not the creator, a game that isn't `finished`, another game's player, someone invited or picked rather than joined by link, a deleted account. `429` (the per-user write limit). `403 ONBOARDING_REQUIRED` like game creation, a re-prompted user's included (06 §5; alpha A19 review S-2, built by alpha A21) |

### Join links
The token travels in the URL **fragment** (`PUBLIC_URL/join#<token>`), so it never reaches server
or proxy logs. The web page reads it and calls:

| Method | Path | Notes |
|---|---|---|
| POST | `/api/v1/join/lookup` | `{ token }` → `200 { game: { id, gameType, options, resources (as in the envelope), turnTimeoutDays, seatOrder, aiAssistance, creatorName, players (joined only: `{ displayName, kind, aiOwnerName? }`), openSeats, expiresAt } }` or `404` (invalid, revoked, expired, full, a block with anyone holding a row in the game, the viewer declined/left this game, holds an `inert` row in it, or was removed from it by the creator — indistinguishable). A viewer who has already joined gets the `200` (their join would be `409 ALREADY_JOINED`); one holding an invitation in the game gets it even when no seat is open, since joining accepts that invitation. `token` is the fragment as given: 22 base64url characters. A malformed or over-long `token` is `400 BAD_REQUEST`, like any malformed body; a well-formed one that isn't a live link's is the same `404`. The response may also carry `youAreIn: true` when the viewer has already joined the game |
| POST | `/api/v1/join` | `{ token }` → takes an open seat → `200 { game }`; same `404` cases; `409 ALREADY_JOINED`. Blocks are checked against **every** row in the game (`404` if any). If the viewer already holds a `normal` or `hidden` invitation in this game, joining accepts it instead of taking another seat (`joined_via = invitation`); an `inert` row is never accepted (its block makes the join `404` anyway). Server-side retries on version conflict (up to 3 times, 03 §5.2), so callers see `STALE_GAME` only if every retry loses |

Both return `403 ONBOARDING_REQUIRED` until onboarding is complete, and both are rate-limited per
user and per IP (08 §4; lookups and joins share the counters, and every call that passes validation counts, whatever it
answers); a link join counts only against the joiner's own limits, never the
creator's game caps. Joining always requires an explicit tap on Join (07 §1).

### Other
| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/players/recent` | Past opponents (04 `past_opponents`): `{ players: [{ userId, displayName, lastPlayedAt }] }` (an object, like the game list, so it can gain fields without a breaking change), the viewer's own pairs only, newest `last_finished_at` first, up to 50, across all game types. Only people who can be picked (06 §6.1): onboarded humans, not suspended or being deleted, with no block between them and the viewer in either direction. `403 ONBOARDING_REQUIRED` until onboarding is complete (alpha A12) |
| GET | `/api/v1/players/household` | Child profiles (06 §9.6; `404` with `CHILD_PROFILES` off). Session only. `{ players: [{ userId, displayName, adultName? }] }`, the people the viewer may pick in a game with a child that past opponents don't already cover, each one who can be picked (06 §9.6: an adult onboarded, not suspended or being deleted; a child not suspended, being deleted or paused): for an adult, their own child profiles, the children of linked households let through to the viewer's link, and the linked adults (who need a child in the request unless they are past opponents); for a child, everyone it is allowed with. `adultName` is present exactly for a child: its managing adult's display name |
| GET | `/api/v1/games/types/:type/rules?version=` **public** | `200 { type, version, markdown }` from the installed manifest (02 §7.2); `404` for an unknown type or version |
| GET | `/api/v1/games/types/:type/schemas` **public** | JSON Schemas of the module's options, action, view, record and preview (§Versioning) |

## Catalog, config, health

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/config` **public** | `{ appName, appShortName, operatorContact, minAge, privacyRetention?, vapidPublicKey?, turnstileSiteKey?, sourceUrl?, uploadsEnabled, games, childProfiles?: { adultAge } }` — non-sensitive values only (`childProfiles` only with `CHILD_PROFILES` on, 06 §9.1; `sourceUrl` = `SOURCE_URL`, an absolute https URL, absent when unset, 09 §1; `games` = `[{ type, name, description }]` of the enabled game types, from their manifests (02 §7.2), in installation order, for the signed-out landing page (07 §1, alpha A31; unlike `GET /catalog`, which needs a session and leaves out a type whose default options don't resolve for that person, this lists every enabled type, so a type may be listed that the catalog does not offer; the manifest's `name` and `description` are capped and refused control characters at build, 02 §7.2); no icon, options or catalog, which stay behind sign-in; `uploadsEnabled` = framework `DICTIONARY_UPLOADS`; `privacyRetention` = `PRIVACY_RETENTION`, the operator's retention statement for the privacy page, 09 §1, alpha A21) |
| GET | `/api/v1/catalog` | `{ games: [{ type, version, name, description, icon, players, defaultTurnTimeoutDays, defaults, catalog, childProfiles? }] }` for enabled game types (`childProfiles: true`, only with `CHILD_PROFILES` on, for a type that can seat a child, 02 §7.2, 06 §9.7) (`name`, `description`, the sanitised `icon` and the overall `players` bounds come from the manifest, 02 §7.2, so the game picker needs no client chunk). `defaults` follows the create path's rule: the viewer's `lastOptions[type]` if `resolveOptions` accepts it against the current `ctx.resources`, otherwise `{}` (module defaults), so a deleted upload or disabled ruleset is never offered. `catalog` = module `catalog(ctx)` with `ctx.resources` = built-in and operator resources that are enabled (`DICTIONARIES_ENABLED`, `DICTIONARIES_EXTRA`) plus the **viewer's own** non-deleted uploads; it never contains `blob_key`, `sha256` or `size_bytes`, and no download URL (a game's word list is downloaded from its envelope's `resources[].downloadUrl`; nothing is previewed before a game exists, words §9.4). `icon` is SVG markup the server has sanitised; clients render it only as an image from a `data:` URL (`<img src="data:image/svg+xml,…">`), never inline in the page |
| GET | `/api/health` and `/api/v1/health` **public** | `200 { ok: true }` — no version or config details |
| GET | `/manifest.webmanifest` **public** | Generated from config (07 §4) |

## Dictionaries (bring-your-own, words §9.5)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/dictionaries/mine` | The viewer's uploads: `{ id, name, language, wordCount, createdAt, inUseByGames: number }` |
| POST | `/api/v1/dictionaries` | Streamed upload. Headers: `Content-Type: application/gzip`, `X-Dict-Name`, `X-Dict-Language` (both URL-encoded, validated), `X-Dict-Rights: attested`. Body: gzip of the normalised list. `201 { id, wordCount, skipped }`. Errors: `400 INVALID_DICTIONARY { detail: NOT_SORTED · BAD_CHARACTERS · TOO_MANY_WORDS · EMPTY · BAD_NAME }`, `413`, `409 TOO_MANY_DICTIONARIES` (quota, words §9.5), `403 NOT_ALLOWED` (account too new or uploads disabled), `503 UPLOADS_FULL` (instance-wide cap), `429`. Origin check applies; exempt from the JSON rule only. |
| DELETE | `/api/v1/dictionaries/:id` | Owner only (`404` otherwise). Soft delete; see lifecycle in words §9.5. |

No endpoint returns a `serverOnly` dictionary's contents, `blob_key`, `sha256`, or a download URL.

## Blocks

Alpha A23. Session only (§Token scopes). A block is between the viewer and one other person: it is
never shown to them, and what it changes in a lobby is written exactly as a Remove or a Decline
(06 §6.10). It is not invisible: the pair's past-opponent rows go, which either can notice
(accepted residual F-26, 08 T20). `userId` is 1–64 characters.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/blocks` | The viewer's blocks, newest first: `{ blocks: [{ userId, displayName, createdAt }], nextCursor }` (an object, like the game list, so it can gain fields; `displayName` is the person's current name, null only for an account without one), 100 per page (`?cursor=`, opaque). |
| POST | `/api/v1/blocks` | `{ userId }`. Who can be blocked: a past opponent (every pick is one); someone the viewer already blocks (a repeat); or someone whose row in a game where the viewer has any row has been `joined` (the creator's included), the one kind of row the viewer can always attribute. A row never joined never counts, a typed address's open, declined or ended one included: otherwise the answer would tie the address to an account (Q3; alpha A23 review S-1, S2-2). The viewer's own row there doesn't matter, so the holder of an invitation a block made `inert` gets the same answer as after a Remove (S2-1). Since child profiles (06 §9), also the sender of a household request the viewer holds (`normal` delivery), and, for a child, anyone whose row in a game with it has been joined. Anyone else is `404`, as are the viewer's own id and an AI account (never blocked: its owner's blocks apply, 02 §9.2). Until the household blocks routes can undo it (alpha A35), someone of the viewer's own household — a child and its managing adult, or two children of one adult — is `403 NOT_ALLOWED`, after the `404` cases (open-questions Q20, alpha A36 review P-4). A block by or of a managing adult applies to their children, and one between two linked adults also deletes their household link (06 §9.6). Effects, in one batch with the block: the pair's `past_opponents` rows are deleted both ways; and every open invitation (`invited`, `normal` or `hidden`) the person blocked holds in a `lobby` the viewer has joined (or created) becomes `inert` — a versionless row write listed in 03 §5.2, so to them it is gone as if removed and to everyone else it looks as before; where the viewer is only invited, their own accept's check keeps the two apart instead (06 §6.10, review P2-2). Then, for each `lobby` the two share in which the viewer can attribute the other's row (it has been `joined`, or the viewer created the lobby and picked them): if the viewer created it, the other user's seat is removed, exactly as `…/remove-seat` would; otherwise the viewer's own seat is declined, exactly as `…/decline` would (an invited or joined seat alike, 02 §4) — each its own transition, realtime only, no push. At most a per-runtime number of those lobbies per call (Node 50, the Worker 6, 09 §3), oldest first, games this build can run only (02 §7.3); any left get the same effect, as its own transition, at their next Start or accept (02 §4 step 1), or from a repeat. `204` whether or not the block already existed (a repeat is idempotent and re-applies the effects). Counts toward the per-user write limit (`429`). Not onboarding-gated: a re-prompted user (06 §5) may still block. |
| DELETE | `/api/v1/blocks/:userId` | `{ stepUpCode? }`. `204`; `404` if not the viewer's block. A child profile can't unblock (`403 CHILD_NOT_ALLOWED`; its managing adult does, 06 §9.9). An adult who manages a child profile unblocks as an **adult** action (§Households: a current adult confirmation and the household step-up, `403 STEP_UP_REQUIRED` without either code or window), writing `household_unblock`, and can't unblock at all while `CHILD_PROFILES` is off (`403 NOT_ALLOWED`, 06 §9.1). Lifts the block only: past opponents deleted by it stay deleted (they come back only from another game finished together, 06 §6.9) and `inert` seats stay `inert`. Blocking again later needs a Block button, which the app shows only in a lobby, for its creator (07): after an Unblock in Settings, the person can be blocked again in the app only once they invite the viewer, or the viewer joins a lobby they created. Counts toward the per-user write limit (`429`). `403 ONBOARDING_REQUIRED` while onboarding is incomplete or re-prompted (06 §5): unblocking reopens contact, like making a join link |

## Push subscriptions

| Method | Path | Notes |
|---|---|---|
| POST | `/api/v1/push/subscriptions` | `{ endpoint, keys: { p256dh, auth } }` (strict: `PushSubscription.toJSON()`'s `expirationTime` is not sent) — idempotent upsert bound to the current session; endpoint and keys validated per 08 T12, `400 BAD_REQUEST` if refused. An endpoint stored for another user or session moves only when the keys equal the stored ones or that session is no longer live; otherwise nothing changes, with the same `204` (04). `204` |
| DELETE | `/api/v1/push/subscriptions` | `{ endpoint }` — removes it if it belongs to the viewer; otherwise does nothing. `204`. A child profile may always remove one |

Both count toward "any authenticated write per user" (`LIMIT_WRITES_USER_MINUTE`, 08 §4). A child
profile's session may add one only while its `notifications` setting is on (`403
CHILD_NOT_ALLOWED` otherwise) and remove one at any time; turning it off deletes the child's subscriptions (06 §9.10). The
client takes the VAPID public key (`applicationServerKey`) from `GET /api/v1/config`'s
`vapidPublicKey`, which is absent when the instance sends no pushes (alpha A8).

## Feedback

Alpha A28. Session only (§Token scopes). A signed-in person reports a problem or suggests an idea
from inside the app (07 §1 `/feedback`); the operator reads what was sent with `pnpm ops:feedback`
(09 §1.2). No public route returns feedback (the Admin API's `GET /api/v1/admin/feedback`,
planned for M3, is the operator's): it is never shown to another user, and the sender gets back
only its id. People who are signed out use the operator contact on the privacy page instead.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/v1/feedback` | `{ kind, text, screen?, appVersion? }`, strict. `kind`: `"bug"` or `"idea"`. `text`: trimmed, then 1–2,000 characters (UTF-16 code units, as a `textarea`'s `maxlength` counts them), with no control character other than tab and line feed. `screen`: the app's **route pattern** the person came from, never a URL: `/`, or one to four segments each a lowercase word (`a`–`z` and `-`, starting with a letter, at most 24) optionally written as a `:param`, at most 64 characters in all, e.g. `/g/:id` (`^/$\|^(/:?[a-z][a-z-]{0,23}){1,4}$`). The grammar admits no digit, capital, `.`, `%`, `?`, `#`, `@` or scheme, so no id, address, query string or join-link token (06 §6.8) can be stored there. `appVersion`: the client's build identifier, 1–32 of `A`–`Z`, `a`–`z`, `0`–`9`, `.`, `_`, `+`, `-` (the web app sends its service worker's build version, 07 §4). Anything else is `400 BAD_REQUEST`. The server adds the time, the account and the request's `User-Agent` header, cut to its first 256 code points (04 `feedback`). `201 { id }`. `403 ONBOARDING_REQUIRED` while onboarding is incomplete or re-prompted (06 §5); `401 UNAUTHENTICATED` if the account is deleted between the session check and the insert. A child profile's session gets `403 CHILD_NOT_ALLOWED` (06 §9.10). Counts toward the per-user write limit, the per-user feedback limits and, once those pass, the instance-wide feedback cap (08 §4), `429 RATE_LIMITED`; a refused request stores nothing. About 10 D1 statements (09 §3) |

## Email links (unsubscribe)

Every invite and nudge email links to `PUBLIC_URL/api/v1/email/unsubscribe?t=<token>`, and carries the
same URL in `List-Unsubscribe` with `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).
The route lives under `/api/` so it is always server-handled: on Cloudflare it is covered by
`run_worker_first`, and the service worker's navigation fallback never serves the SPA shell for it
(03 §9, 07 §4). The token is `base64url(payload ‖ HMAC(K_unsub, payload))` with payload
`{ v: 1, purpose: "invites" | "nudges", emailId }`; it doesn't expire, and it never contains the
address. Concretely (alpha A6): the payload is the UTF-8 JSON text `{"v":1,"purpose":…,"emailId":…}`
and the MAC its raw 32 bytes, appended; a token is accepted only if it is unpadded base64url of at
most 512 characters, its MAC verifies (constant time), and its payload parses strictly to exactly
that shape (`emailId` 64 lower-case hex). Anything else is invalid, with no detail. A `nudges`
token finds the account by `users.email_id` (04); one that finds none (the account was deleted)
changes nothing and answers the same page.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/email/unsubscribe?t=` **public** | Server-rendered HTML page (`text/html`, shared security headers, `Cache-Control: no-store`) with a confirm button. **Never changes state.** Invalid token → the same page with a generic message |
| POST | `/api/v1/email/unsubscribe?t=` **public** | Form-encoded (`List-Unsubscribe=One-Click` per RFC 8058, or the page's button); the body isn't needed or read, the token is the authority. Adds the `emailId` to `email_suppressions` (`invites`; an existing row keeps its reason) or turns off email nudges for that user and clears `users.email_id` (`nudges`). Idempotent. Not rate-limited, deliberately (08 §4). Exempt from the Origin and JSON rules (mail clients post cross-origin). Always `200` with the same page: "done" for a valid token whatever it changed, the generic message for an invalid one |

## API tokens and AI accounts (06 §8, 02 §9) — session only

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/v1/me/tokens` | | `{ id, name, scopes, actsAs: { userId, displayName, kind }, createdAt, expiresAt, lastUsedAt }[]` for the viewer and their AI accounts; never the token or its hash |
| POST | `/api/v1/me/step-up/otp` | `{ purpose: "token_create" \| "token_admin" \| "child_create" \| "household" \| "child_pair" }` (the last three only with `CHILD_PROFILES` on and an adult-confirmed account, 06 §9.2; otherwise `400 BAD_REQUEST` and `403 ADULT_CONFIRMATION_REQUIRED`; built for them in alpha A33, the token purposes at M3) | `202` — emails a code for that purpose; the household purposes' code, verified by the action it is sent with (`stepUpCode`), also opens the session's 10-minute household step-up window (06 §9.2); the email names the action ("Code to create an API token", "Code to create an **admin** token") and uses a template distinct from sign-in (06 §7). Rate-limited separately from sign-in (08 §4) |
| POST | `/api/v1/me/tokens` | `{ name, scopes, expiresInDays, agentId?, code }` | `201 { id, token }` — the token is shown **once**. `code` must be a fresh code of purpose `token_create`, or `token_admin` when `scopes` is `["admin"]`. `scopes` is either a non-empty subset of `read`, `play`, `games:create`, `join` (with `read` always included), or exactly `["admin"]` (admins only, acting as themselves, never with other scopes, never for an agent). `expiresInDays`: 1–365, or 1–30 for `admin`. `agentId` must be one of the viewer's AI accounts; agent tokens may have only `read` and `play`. `name` follows the display-name rules (06 §5.1). Creating an `admin` token emails **every** admin and writes `admin_audit`. Errors: `400 INVALID_CODE`, `400 BAD_REQUEST`, `403 ONBOARDING_REQUIRED`, `409 TOO_MANY_TOKENS` (10 live per account) |
| DELETE | `/api/v1/me/tokens/:id` | (none) | `204`; revokes at once; `404` if not the viewer's or their agent's |
| GET | `/api/v1/me/agents` | | `{ id, displayName, createdAt, tokenCount }[]` |
| POST | `/api/v1/me/agents` | `{ displayName }` | `201 { id, displayName }`; display-name rules apply (06 §5.1); shown as "<owner>'s AI <name>" everywhere; counts toward the owner's rename budget (06 §5) and a daily creation limit (08 §4). `409 TOO_MANY_AGENTS` (3 live), `403 ONBOARDING_REQUIRED`, `429 RATE_LIMITED` |
| PATCH | `/api/v1/me/agents/:id` | `{ displayName }` | `200`; rename limit as for people (06 §5) |
| DELETE | `/api/v1/me/agents/:id` | (none) | `204`; runs account deletion for the agent (04 §Account deletion): its tokens are revoked and its active seats resign |

## Households and child profiles (06 §9) — session only

Alpha A30 (spec). Every route here answers the `404 NOT_FOUND` of an unregistered path while
`CHILD_PROFILES` is off, except that `GET /api/v1/household/children`,
`GET /api/v1/household/children/:id/games`, `POST …/children/:id/games/:gameId/leave`,
`GET` and `DELETE …/children/:id/devices*` and `DELETE /api/v1/household/children/:id` keep
answering an adult who manages child profiles
(06 §9.1). Callers are adults' sessions: a child profile gets `403 CHILD_NOT_ALLOWED`, a token
`403 INSUFFICIENT_SCOPE`. Every write counts toward the per-user write limit (`429`).

**Ownership first.** Before any gate, every id the request names is resolved against the viewer's
own household: `:id` must be one of the viewer's child profiles, `:sessionId` that child's,
`:gameId` a game it holds a row in, `:userId` someone the viewer is linked with (on the links
routes) or the child blocks (on the blocks routes) and a request `:id` one the viewer sent or holds, each `404` otherwise; each
`childIds` entry must be one of the viewer's child profiles, `400 BAD_REQUEST` otherwise. So no
gate's answer (`CONSENT_REQUIRED` included) is ever about someone else's child (06 §9.2).

Gates (06 §9.2), checked in this order. A route whose body can carry changes of different kinds
takes the strictest gate among the fields sent, as its row says:

- Routes marked **adult** add a child or widen who can reach one. They need an onboarded account
  that isn't re-prompted (`403 ONBOARDING_REQUIRED`), a current adult confirmation
  (`403 ADULT_CONFIRMATION_REQUIRED`), for a route about one child that child's consent to the
  current wording (`403 CONSENT_REQUIRED`), and the household step-up: a `stepUpCode` of the
  route's purpose, or the session's household step-up window (or, for a pairing code, a sign-in in
  the last 15 minutes). Without either, `403 STEP_UP_REQUIRED`; a wrong, expired or other-purpose
  code is `400 INVALID_CODE`. A verified code opens the window (10 minutes). Inside the window (or
  the 15 minutes) a `stepUpCode` sent is neither checked nor used up (06 §9.2).
- Routes marked **onboarded** need an onboarded account that isn't re-prompted, as every other
  onboarding-gated route does: one that never finished onboarding and one re-prompted after a
  `MIN_AGE` rise (06 §5) both get `403 ONBOARDING_REQUIRED`. They need no adult confirmation, no
  consent and no step-up.
- Every other route (reading and restricting) has no gate beyond the session.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/v1/household/children` | | `{ children: [{ id, displayName, settings: { notifications, theme }, consentRequired, createdAt, deviceCount }] }`; `consentRequired` is true while the child's consent was given to an older wording |
| POST | `/api/v1/household/children` **adult** (`child_create`) | `{ displayName, consent: true, stepUpCode? }` | `201 { id, displayName }`. Display-name rules (06 §5.1), `400 BAD_REQUEST`; `consent` must be `true`. Stores the consent time and `CHILD_CONSENT_VERSION`. `409 TOO_MANY_CHILDREN` (`LIMIT_CHILDREN_PER_ADULT` live), `429 RATE_LIMITED` (child names per 30 days); the counts and the insert are one guarded statement. Writes `child_created` |
| PATCH | `/api/v1/household/children/:id` (gate per field) | `{ displayName?, settings?: { notifications?, theme? }, consent?: true, stepUpCode? }` | `200` as in the list. The strictest gate among the fields sent: `consent: true` is **adult** (`household`; the consent gate itself doesn't apply to it) and stores the current wording's time and version; `displayName`, `theme` and `notifications: true` are **onboarded**; `notifications: false` (which deletes the child's push subscriptions) is open. A rename counts toward the child-name budget (`429`) |
| DELETE | `/api/v1/household/children/:id` | (none) | `204`; deletes the child profile (04 §Account deletion with its game steps, no step-up); writes `child_deleted` and emails the adult a notice naming no child (06 §9.3) |
| POST | `/api/v1/household/children/:id/pairing-code` **adult** (`child_pair`) | `{ stepUpCode? }` | `201 { code, expiresAt }`, shown once (06 §9.4); `code` is the 10 characters, which the app shows as two groups of five; replaces any live code. `429` (`LIMIT_PAIRING_CODES_USER_DAY`). Writes `child_pairing_code_created` |
| GET | `/api/v1/household/children/:id/devices` | | `{ devices: [{ id, createdAt, lastSeenAt, userAgent }] }`, the child's live sessions |
| DELETE | `/api/v1/household/children/:id/devices/:sessionId` | (none) | `204`; signs that device out (session deleted, sockets closed, push subscription gone, 06 §4); `404` if not this child's. Writes `child_device_signed_out` |
| DELETE | `/api/v1/household/children/:id/devices` | (none) | `204`; signs every device of the child out and deletes the child's live pairing code, if any (06 §9.9). Writes one `child_device_signed_out` |
| GET | `/api/v1/household/children/:id/games` | `?cursor=` | `{ games: [{ id, gameType, status, endReason, players: [{ userId?, displayName, seat, state }], summary: { headline }, createdAt, lastActionAt }], nextCursor }`, the child's games as `GET /api/v1/games` selects them for the child (the hidden-invitations rule aside: a child has none). `players` are exactly as the child's own envelope shows them (§Common types' rule for rows never joined, judged for the child), with `userId` wherever the child's envelope has one; `displayName` is a string or `null` exactly where the child's envelope has `null` (a row never joined, or a deleted account's), and `seat` a number or `null` (before the start), the seat the summary's placeholders name (02 §5). `summary` is the **public** summary (`summary(state, null)`, or the stored public final summary), never the child's seat view or summary (06 §9.9, 04 invariant 4) |
| POST | `/api/v1/household/children/:id/games/:gameId/leave` | `{}` | Takes the child out of the game as the child's own transition: a lobby decline or leave, Cancel for a lobby the child created, a decline before its first action, or a resign, whichever 02 §4 allows (`409 WRONG_STATUS` when none does, e.g. a finished game). The server reads the game's current `version` and retries a lost race up to 3 times (then `409 STALE_GAME`). `204` (the adult isn't a member). `404` if the child holds no row in it |
| GET | `/api/v1/household/children/:id/blocks` | `?cursor=` | as `GET /api/v1/blocks`, for the child |
| POST | `/api/v1/household/children/:id/blocks` | `{ userId }` | as `POST /api/v1/blocks` with the child as the blocker (eligibility judged for the child) |
| DELETE | `/api/v1/household/children/:id/blocks/:userId` **adult** (`household`) | `{ stepUpCode? }` | as `DELETE /api/v1/blocks/:userId` for the child. Writes `household_unblock` |
| GET | `/api/v1/household/links` | | `{ links: [{ userId, displayName, createdAt, childIds }], sent: [{ id, invitedAs, expiresAt }], received: [{ id, fromUserId, fromName, fromEmail, createdAt, expiresAt }] }`. `fromUserId` is for the request screen's Block (`POST /api/v1/blocks`, which accepts the sender of a request the viewer holds). `childIds`: the viewer's own children let through that link. `sent` lists every request the viewer sent until it is approved, withdrawn or expires, `inert` and declined ones alike ("Waiting"); `received` only `normal` live requests addressed to the viewer |
| POST | `/api/v1/household/links` **adult** (`household`) | `{ email } \| { userId }, stepUpCode?` | `202 {}` for every valid address, whatever it resolves to (Q3, 06 §9.6), and for a literal repeat of a live request or a pick of an adult already linked. `userId` must be a past opponent who can be picked (as `POST /api/v1/games`) or an adult already linked with the viewer (a no-op), else `400 INVALID_INVITEES`. Own address or id `400 BAD_REQUEST`. `429` (`LIMIT_HOUSEHOLD_REQUESTS_USER_DAY`); `409 TOO_MANY_HOUSEHOLD_REQUESTS` (`LIMIT_HOUSEHOLD_REQUESTS_LIVE`, 20 live, declined ones included); the counts and the insert are one guarded statement |
| PATCH | `/api/v1/household/links/:userId` (gate per field) | `{ childIds, stepUpCode? }` | Sets which of the viewer's children may play through the link (06 §9.6). Adding any child is **adult** (`household`, with each added child's consent current); removing only needs no gate, and applies 06 §9.7 rule 5 to every pair it stops allowing in the same call. A request that passes no **adult** gate only deletes rows; under the gate each added row is inserted by one statement guarded on the link row still existing. `childIds` must be the viewer's own children (`400 BAD_REQUEST`); `404` if there is no link. `200` with the link as listed. Writes `child_link_access_changed` |
| DELETE | `/api/v1/household/links/requests/:id` | (none) | Withdraws a sent request, declined ones included. `204`; `404` if not the viewer's |
| POST | `/api/v1/household/links/requests/:id/approve` **adult** (`household`) | `{ stepUpCode? }` | `204`; deletes any `household_link_children` rows left for the pair, then writes the link, guarded in the same statement on no block between the two and both still adult-confirmed (otherwise the same `404` as an unknown id), with no child let through; deletes this request and the approver's own requests to the requester, and makes the requester's other requests to the approver `inert` (06 §9.6). Writes `household_link_changed` |
| POST | `/api/v1/household/links/requests/:id/decline` | `{}` | `204`; makes the request `inert`, so the requester sees no change (06 §9.6) |
| DELETE | `/api/v1/household/links/:userId` | (none) | `204`; removes the link with its children rows and applies 06 §9.7 rule 5 to every pair it stops allowing; `404` if there is none. Writes `household_link_changed` |

## Token scopes

Every route is listed here, with what may call it, including routes that aren't OpenAPI
operations (the WebSocket, the unsubscribe page, the manifest, the health routes and the dev-only
routes). The server enforces this table from the `x-scope` value on each OpenAPI operation
(§Versioning) and from the same table for the other routes. A route-enumeration test walks the
**final Hono router** (`app.routes`) of **both runtime builds** (Node and Worker, with every
runtime-specific route mounted) and fails if any registered route lacks an entry; at runtime a
route with no entry answers `403`: **deny by default**. "Session" means a cookie session only; a
token gets `403 INSUFFICIENT_SCOPE`. "Agent" says whether an AI account's token may call it
(otherwise `403 AGENT_NOT_ALLOWED`). "Child" says what a child profile's session may call (06
§9.5; otherwise `403 CHILD_NOT_ALLOWED`): deny by default, so a route with no Child entry refuses
children, and the route-enumeration test also checks every route with a child session.

| Routes | Credential | Agent | Child |
|---|---|---|---|
| `/api/health`, `/api/v1/health`, `/api/v1/config`, `/api/v1/openapi.json`, `/api/v1/games/types/:type/{rules,schemas}`, `/api/v1/auth/otp/*`, `/api/v1/auth/pair`, `/api/v1/email/unsubscribe` (GET page and POST), `/manifest.webmanifest` | public | — | — |
| `/__dev/*` (e.g. `/__dev/emails`) | public, **dev only**: registered only when `isLocalDev(config)` (06 §4), never in a production-config build (the enumeration test runs on production config and asserts they're absent) | — | — |
| `GET /api/v1/me`, `GET /api/v1/games`, `GET /api/v1/games/:id`, `GET /api/v1/games/:id/history`, `GET /api/v1/catalog`, `POST /api/v1/games/:id/preview` | session or `read` | yes | yes |
| `POST /api/v1/games/:id/actions`, `…/resign`, `…/seen`, and `…/decline` by a `playing` seat before its first action | session or `play` (for seats the token's user already holds) | yes | yes |
| `POST /api/v1/games`, `…/start`, `…/cancel`, `…/remove-seat`, `…/join-link` (POST/DELETE), `…/add-player`, `…/rematch`, `GET /api/v1/players/recent` | session or `games:create` (tokens: no email invitees and no child profile; a `…/rematch` that would accept an invitation also needs `join`) | no | yes, except `…/join-link` and `…/add-player` |
| `POST /api/v1/join/lookup`, `POST /api/v1/join`, `…/accept`, `…/leave`, and `…/decline` of a lobby invitation or lobby seat | session or `join` | no | `…/accept`, `…/leave` and `…/decline` only |
| `PATCH /api/v1/me`, `POST /api/v1/me/under-age`, `/api/v1/me/delete/otp`, `DELETE /api/v1/me`, `/api/v1/me/sessions*`, `/api/v1/me/tokens*`, `/api/v1/me/step-up/otp`, `/api/v1/me/agents*`, `/api/v1/auth/logout*`, `/api/v1/blocks*`, `/api/v1/push/*`, `/api/v1/feedback`, `/api/v1/dictionaries*`, `/api/v1/household/*`, `GET /api/v1/players/household` | session | no | `PATCH /api/v1/me` (`settings.theme` only), `POST /api/v1/auth/logout`, `GET` and `POST /api/v1/blocks`, `/api/v1/push/*` (adding a subscription only while its `notifications` setting is on) and `GET /api/v1/players/household` only |
| `GET /api/v1/ws` | session (cookie) only; bearer tokens are rejected | no | yes |
| `/api/v1/admin/*` | an `admin` token only (§Admin API) | no | no |

`read` is always part of a non-admin token. A token for an AI account acts as that agent, so its
view is the agent's seat's view; it stops working while the agent's owner isn't onboarded
(06 §8). The default scopes offered in the app are `read` + `play`; `games:create` and `join` are
opt-in and the app explains that an assistant should never need them.

## Admin API

Operators manage an instance through `/api/v1/admin/*`. Workers has no shell to log in to, so every
administrative task is an endpoint; the `pnpm admin:*` commands are thin clients of it (09 §1.2).

- **Who:** users whose email is listed in `ADMIN_EMAILS` (09). Not stored in the database; checked
  on every request.
- **How:** only a bearer token with the exclusive `admin` scope (06 §8: max 30 days, created with
  its own `token_admin` step-up code, every admin notified) belonging to a current admin. There is
  no cookie-based admin access in v1 (the web app has no admin screens). `@your-move/api-client`
  and `@your-move/mcp` refuse admin tokens unless explicitly told otherwise.
- **Non-admins** — any request without a valid admin token, including signed-in users and other
  tokens — get `404 NOT_FOUND` on every admin route, as if it didn't exist. The `/api/v1/admin/`
  prefix answers this `404` **before** any token validation, so a missing, expired, unknown or
  non-admin token all look the same (the global `401` for bad tokens never applies there). These refusals are
  logged and rate-limited per user and per IP bucket (08 §4), not written to `admin_audit`.
- Requests from admin principals — allowed or refused (e.g. validation errors) — are written to
  `admin_audit` (04) with a stable actor key, action, target and request id. Separate rate limits
  (08 §4).
- **Admins never see hidden game state** (no racks, bags, decks or other seats' views of an
  `active` game; the same secrecy rules as everyone, 04 invariant 4) and never browse email
  addresses: users are looked up only by an exact address (matched by its HMAC) or by id.
- The admin's `reason` text is stored in `admin_audit` only and **never shown to players**.
- Not part of the public OpenAPI document (§Versioning).

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/v1/admin/status` | | Instance status: version, enabled game types and installed packages, migration level, counts (users, active games, games by type and status, sessions), orphaned games (02 §7.3), sweep last-run times, email-provider health, rate-limit breaker state. No personal data |
| POST | `/api/v1/admin/users/lookup` | `{ email }` or `{ id }` | `200 { id, kind, displayName, createdAt, onboardedAt, suspendedAt, gameCounts, agentCount }` or `404`. The email is never echoed back |
| POST | `/api/v1/admin/users/:id/suspend` | `{ reason }` | `204`; sets `suspended_at`, revokes sessions and tokens (incl. its agents'), and deletes the sessions and live pairing codes of the child profiles it manages, which are then treated as suspended with it; `:id` may also be a child profile, suspended on its own (06 §9.11); cancels the `lobby` games the user created and declines their pending invitations (realtime only); active games continue and time out normally. Sign-in is refused with the generic sign-in response (06 §3) — never revealing the suspension to someone who only knows the address; a signed-in client gets `403 SUSPENDED` |
| POST | `/api/v1/admin/users/:id/unsuspend` | `{}` | `204`. Unsuspending an adult lifts their children's derived suspension, but not a child's own, which is lifted only by its id (06 §9.11) |
| POST | `/api/v1/admin/users/:id/revoke-sessions` | `{ revokeTokens?: boolean }` | `204` |
| DELETE | `/api/v1/admin/users/:id` | `{ reason }` | `202`; runs account deletion (04) |
| POST | `/api/v1/admin/games/:id/cancel` | `{ reason }` | `204`; operator cancel (02 §4): a `lobby` game ends `cancelled`; an `active` (or orphaned) game ends `cancelled` with no ranking and players get a "cancelled by the operator" notice; `409 WRONG_STATUS` otherwise |
| GET | `/api/v1/admin/dictionaries` | `?source=builtin\|operator\|upload&cursor=` | Dictionaries with metadata (id, source, name, language, word count, created, owner id for uploads, games using it) — never contents, blob keys or hashes |
| POST | `/api/v1/admin/dictionaries` | streamed upload exactly as the user upload route: gzip body, metadata in headers `X-Dict-Id`, `X-Dict-Name`, `X-Dict-Language` | `201`; adds an **operator** dictionary, always `serverOnly` (09 §1), enabled at once; same validation pipeline (words §9.5). An id listed in `DICTIONARIES_EXTRA` but not yet added is reported by `status` |
| DELETE | `/api/v1/admin/dictionaries/:id` | `{ reason }` | `204`; for **any** operator dictionary or user upload (the takedown path, 08 T23): marked deleted, unusable for new games, purged once unreferenced (words §9.5) |
| GET | `/api/v1/admin/email-suppressions` | `?cursor=` | `{ emailId, reason, createdAt }[]` — HMACs only, never addresses |
| DELETE | `/api/v1/admin/email-suppressions` | `{ email }` | `204`; removes the suppression for that exact address (e.g. a user asked to receive invites again) |
| GET | `/api/v1/admin/audit` | `?cursor=` | `admin_audit` rows, newest first |
| GET | `/api/v1/admin/feedback` | `?since=&cursor=` | Feedback (§Feedback, 04 `feedback`), oldest first, with the fields of `pnpm ops:feedback` (09 §1.2); never an email address or display name. Its reporter reference is keyed exactly as the command's, HMAC-SHA256 under a key only the operator holds (a secret configured for this purpose, never derived from `APP_SECRET`), so it stays pseudonymous to anyone who reads the tracker without that key (review A28-P-1, S-1). Planned with the rest of the Admin API (M3), for Workers, where there is no database file to read |

## Errors

Framework codes (reserved; modules can't use them, 02 §2.2):

| Status | Codes |
|---|---|
| 400 | `INVALID_CODE`, `INVALID_ACTION`, `INVALID_OPTIONS`, `CHILD_RESTRICTED` (a game with a child given something it can't have, 06 §9.7), `INVALID_SEAT_COUNT` (seat count outside `players(options)`), `INVALID_TIMEOUT`, `INVALID_INVITEES`, `AI_SEATS_NOT_ALLOWED`, `CANNOT_PLAY_SELF`, `UNKNOWN_GAME`, `INVALID_DICTIONARY`, `BAD_REQUEST` |
| 401 | `UNAUTHENTICATED` |
| 403 | `BAD_ORIGIN`, `NOT_ALLOWED`, `ONBOARDING_REQUIRED`, `AI_NOT_ALLOWED`, `INSUFFICIENT_SCOPE` (token lacks the route's scope, or the route is session only, §Token scopes), `AGENT_NOT_ALLOWED` (an AI account's token on a route agents can't use), `CHILD_NOT_ALLOWED` (a child profile's session on a route or field it can't use, 06 §9.5), `ADULT_CONFIRMATION_REQUIRED` (a household action without a current adult confirmation, 06 §9.2), `STEP_UP_REQUIRED` (an **adult** household action sent without a step-up code outside the household step-up window, 06 §9.2), `CONSENT_REQUIRED` (an **adult** household action for a child whose consent was given to an older wording, 06 §9.2), `SUSPENDED` |
| 404 | `NOT_FOUND` |
| 409 | `STALE_GAME`, `GAME_NOT_ACTIVE`, `GAME_UNAVAILABLE` (orphaned game, 02 §7.3), `NOT_YOUR_TURN`, `WRONG_STATUS`, `NOT_ENOUGH_PLAYERS`, `INVALID_SEATS` (module `validateStart` failed, at create or start), `ALREADY_ACTED`, `ALREADY_JOINED`, `TOO_MANY_GAMES`, `REMATCH_UNAVAILABLE` ("Too few players from this game are left to play it again.": fewer than the game's minimum left from a finished game to rematch with, alpha A15), `TOO_MANY_DICTIONARIES`, `TOO_MANY_TOKENS`, `TOO_MANY_AGENTS`, `TOO_MANY_CHILDREN`, `TOO_MANY_HOUSEHOLD_REQUESTS` (live household requests, 06 §9.6) |
| 413 / 415 | `TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` |
| 429 | `RATE_LIMITED` |
| 500 | `INTERNAL` — never carries detail; the log records a request id only, never inputs or state (09 §5) |
| 503 | `UPLOADS_FULL` |

Logs never contain request bodies or input-derived messages (09 §5). A request rejected with one
of the statuses that has a single code above (`400 BAD_REQUEST`, `401`, `404`, `413`, `415`,
`429`), such as a body over the limit, malformed JSON or a failed validation, keeps that status and
code and is logged below error level with the error's class and stack frames but not its message,
which can quote the input. Anything else is a server fault, answered `500 INTERNAL` and logged at
error level with class, message and stack: an error raised with a `5xx` status or with a status
whose code only the handler can choose (`403`, `409`), and a parse error in anything but the
request (stored JSON, an engine). The one exception to logging the message is a parse error
(`SyntaxError`): its message quotes the text being parsed, so it is logged at error level with its
class and stack frames only. Stack frames never include any line of the message, which can span
several lines.

**Module errors** from `validate` and `preview` are returned as `400 { error: { code, message,
detail } }` with the module's code and detail as-is. From `resolveOptions` and `validateStart` they
are wrapped: `400 INVALID_OPTIONS` / `409 INVALID_SEATS` with `detail: { code, detail }`.

`401 UNAUTHENTICATED` also covers an unknown, expired or revoked token (indistinguishable).

## WebSocket `GET /api/v1/ws`
- Cookie-authenticated only (bearer tokens are rejected); `Origin` MUST match `PUBLIC_URL` (else
  reject the upgrade with `403`).
  Per-IP upgrade rate limit (08 §4).
- Server → client messages (JSON): `game.created { gameId }`, `game.updated { gameId, version }`,
  `games.changed`. Sent only to members (04 §Membership). Keep-alive: client sends the literal text
  `ping`, server replies `pong` (auto-response on Cloudflare). Any other client message, or a
  message > 1 KiB, closes the socket.
- Close codes: `4000` max lifetime reached (reconnect), `4401` session revoked/invalid (go to
  sign-in), `4429` too many sockets.
- Max 5 concurrent sockets per user; oldest is closed (`4429`) when exceeded.
