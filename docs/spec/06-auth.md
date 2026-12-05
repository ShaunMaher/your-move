# 06 — Auth & accounts

Sign-up and sign-in are the same flow. There are no passwords and no magic links.

## 1. Why codes, not magic links

On iOS, a home-screen web app has its **own cookie jar, separate from Safari**. A magic link tapped
in Mail opens Safari, signs *Safari* in, and leaves the installed app signed out. A typed (or
autofilled) one-time code signs in whichever context the user is actually in. Codes are therefore a
hard requirement, not a preference.

## 2. Flow

```
[Enter email] --POST /otp/request--> server issues challenge, emails code
[Enter code]  --POST /otp/verify-->  server verifies, creates user if new, creates session
   ├─ onboarding incomplete → [Display name + age confirmation] → PATCH /me (claims invites) → [Game list]
   │                          └─ "I'm under MIN_AGE" → POST /me/under-age (new account: deleted;
   │                                                   re-prompted account: this session signed out)
   └─ otherwise             → [Game list]

[Enter pairing code] --POST /auth/pair--> a child profile's session (§9.4; only with CHILD_PROFILES on)
```

## 3. One-time codes

- 8 digits, generated with CSPRNG and rejection sampling (uniform 00000000–99999999). Shown in
  emails as two groups of four (`1234 5678`) for readability; input strips the space (§3.3).
- Stored only as `HMAC-SHA256(K_otp, challengeId ‖ code)` where `K_otp` is the HKDF subkey
  `otp/v1` (09 §1); compared in constant time.
- Valid for **10 minutes**, **single use**, max **5 verify attempts** per challenge (then the
  challenge is burned).
- Up to **3 live challenges** per email may exist; a verify is checked against each live
  challenge (newest first, each check consuming one attempt on that challenge). Issuing a 4th
  burns the oldest. This prevents an attacker invalidating the victim's freshly received code by
  requesting another (sign-in DoS).
- Rate limits (all via `rate_limits`, full table in 08 §4; IP bucketing rules in 08 §4.1):
  - per email: 5 code requests / hour, 10 / day; 10 failed verifies / hour across challenges, one
    counter shared by sign-in and step-up codes (§7). A request refused for its IP counts towards
    none of the per-email limits.
  - per IP: 20 code requests / hour, 50 verify attempts / hour.
  - Exceeding a per-email request limit: **no challenge is created, no existing challenge is
    touched, no email is sent**, and the response is still `202` (avoids enumeration and
    email-bombing). Exceeding a per-IP limit returns `429`.
  - Exceeding the per-email failed-verify limit: verifies for that email return `429 RATE_LIMITED`
    until the window passes (temporary lockout; accepted residual DoS risk, logged in
    `docs/security/findings.md`).
  - **Global circuit breaker**: if instance-wide failed verifies exceed a threshold (default 500 /
    hour) or OTP emails exceed the global cap (08 §4), log an alert and, if Turnstile keys are
    configured, require Turnstile on `/otp/request` automatically for 24 h.

### 3.1 Atomicity (MUST)

Attempt counting, consumption and rate limiting must be race-free under parallel requests:

- Before comparing a code: `UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND
  attempts < 5 AND consumed_at IS NULL AND expires_at > ? RETURNING code_hash, emailed`. Zero rows ⇒
  treat as invalid. A challenge with `emailed = 0` (§3.2) still consumes the attempt and runs the
  comparison, then always fails, so it does the same work as a real one and can never be satisfied.
- On match: `UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`. Only
  the request that changes 1 row proceeds to create a session (invites are claimed later, at
  onboarding, §6.4).
- Rate-limit counters: `INSERT ... ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1
  RETURNING count`, then compare. Limits use two adjacent fixed windows weighted (sliding-window
  approximation) to avoid double bursts at window boundaries.
- M2 acceptance includes a test firing 50 parallel verifies at one challenge: at most 5 are
  evaluated and at most 1 succeeds, on both drivers.

### 3.2 Timing parity (MUST)

- `/otp/request` performs the same DB operations on every path (known/unknown email, limited/not)
  and always sends email via `waitUntil` after responding — never awaited in the request. In
  particular, when an unknown email is silently refused because its IP bucket is over the
  new-accounts limit (08 §4), a challenge is still inserted (`emailed = 0`, so it can never be
  satisfied, §3.1), so a following wrong `/otp/verify` does the same attempt-counting work for known and
  unknown addresses.
- A request that sends nothing (per-email limit, new-accounts limit) adds 1 to a separate,
  never-read counter (`silent`) instead of the instance-wide email counters, and schedules a
  background task that does nothing, so every path does the same work before the response. Adding
  0 would write nothing, and not scheduling would skip a step; both made the silent paths
  measurably quicker. Parity covers the work before the response. What happens afterwards on the
  new-accounts-limited path (no email is sent where a known address would get one, and
  the instance-wide cap isn't charged, because it counts sends and is judged on whether a send
  would happen) differs by design (08 §4) and is an accepted risk (findings.md F-14).
- `/otp/verify` computes an HMAC against a dummy key/value when no live challenge exists.
- M2 includes a loose statistical timing test for both endpoints.

### 3.3 Email and input

- Email: subject `"<code> is your <APP_NAME> sign-in code"` with the 8 digits ungrouped (one-time-code
  autofill reads the subject); body repeats the code in two groups, says it expires
  in 10 minutes, "We will never ask you for this code — don't share it with anyone", "If you didn't
  request this, ignore this email", and the approximate request time. A link to the app is fine;
  it must not carry the code.
- Addresses are normalised (04 conventions) before any limit, counter or lookup, identically for
  every address, including the domain rule there: the address stored and counted is the address
  the email is delivered to (09 §2), never a form a URL parser or mail server would rewrite.
- Input field: `inputmode="numeric"`, `autocomplete="one-time-code"`, `pattern="[0-9]*"`,
  paste-friendly (strip spaces/dashes).
- Optional, operator-configurable: Cloudflare Turnstile on `/otp/request` (works on both targets).
  Off by default; enabling it is a documented exception to the "no third-party client resources"
  rule (CSP gains `script-src`/`frame-src https://challenges.cloudflare.com`; privacy page updated).

### 3.4 Guessing odds

Per targeted email: ≤ 10 failed verify requests / hour, each tested against ≤ 3 live codes ⇒
≤ 720 code guesses / day ⇒ ≈ 0.0007 % chance per day with 8 digits (and the attacker must keep the
victim's account supplied with live challenges, which the victim sees as unsolicited code emails).
Across many targets the binding limits are per-IP-prefix (08 §4.1) and the global breaker: at most
≈ 500 failed verifies/hour instance-wide before Turnstile engages ⇒ ≤ 1,500 guesses ⇒ ≈ 0.0015 %
expected takeovers per hour of sustained attack, which is loud (alerts) and then throttled.
8 digits chosen by the owner (Q13); iOS/Android one-time-code autofill makes the extra length
mostly painless.

## 4. Sessions

- On successful verify: generate a 256-bit random token, store `SHA-256(token)` in `sessions`, and
  set cookie:
  `__Host-sid=<token>; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000` (400 days, the
  browser maximum).
- Sliding expiry: session valid for **180 days since last use**; `last_seen_at` refreshed at most
  once per hour per session to limit writes, and only by a request the session gate lets through:
  a request refused as suspended, or a child's while `CHILD_PROFILES` is off (§9.1), isn't use
  (alpha A32 review S-1). Absolute cap 400 days, then re-verify.
- Session tokens are rotated on sign-in only (no privilege changes exist that would need rotation).
- Logout deletes the session row and clears the cookie; logout-all deletes all rows for the user
  and, when asked (`revokeTokens`, offered and pre-checked in the app), also revokes every API token
  of the user and their AI accounts (§8), and, when asked (`signOutChildren`, offered and pre-checked
  for an adult who manages child profiles), deletes every session and live pairing code of their
  child profiles too (§9.9).
- **Revocation is complete**: deleting a session (logout, logout-all, revoke from the sessions list,
  account deletion) also deletes push subscriptions bound to it (FK cascade, 04) and closes its live
  WebSockets (the server publishes a `session.revoked` control message to the user's realtime
  channel; sockets are tagged with their session id and closed with code `4401`). Sockets also have
  a 24 h maximum lifetime, so a missed revocation can't outlive a day (03 §6).
- On sign-out (and logout-all) the client also unsubscribes its push subscription and clears
  per-game local state — shared devices. Game modules keep per-user, per-game state only in
  `localStorage` keys under the reserved prefix `ym.game.` (`ym.game.<gameType>.<userId>.<gameId>`,
  02 §3, 07 §2), so one `clearClientState()` removes every such key, and nothing else of a
  module's survives the session. It runs on sign-out and sign-out everywhere, in every open tab (a
  `BroadcastChannel` message); a tab that becomes visible checks `/api/v1/me` again, and a launch
  that finds no session clears the game keys too, so a session ended from another device clears
  them as well. The shell's **public word-list cache**
  (`dictionaries-v1`, 07 §4) deliberately survives sign-out: it holds only public, content-addressed
  lists (each stored under the digest of its own contents) and nothing of any user. So does the shell's
  `ym.install-dismissed` flag (07 §4): per device, no user data, and kept across sign-out on
  purpose, the `ym.push-offered` flag (07 §4, alpha A8), the `ym.turn-reminder` dismissal record
  (07 §4, alpha A27) and the `ym.theme` copy of the theme choice (07 §5, alpha A9), for the same
  reasons. The device's
  push subscription does not survive: `clearClientState()` unsubscribes it in the browser (the
  server already deleted its row with the session), and so does a launch that finds no session,
  beside clearing the game keys (the return path is kept, as above).
- **Suspension** (05 §Admin API): suspending a user deletes their sessions and revokes their tokens
  (with the same socket closing as above), cancels the lobbies they created and declines their
  pending invitations (realtime only); their active games continue and time out normally. The
  admin's reason is never shown to anyone. While suspended, `/otp/request` still answers `202` as
  always, but the email sent is a fixed "Your account is suspended" notice instead of a code, so
  only the address holder learns of it; any request with a surviving session gets
  `403 SUSPENDED`.
- **Deletion pending** (04 §Account deletion): an account whose deletion has started and isn't
  finished (an adult waiting for the sweep to delete their children) can't sign in: verifying a
  code for it answers `400 INVALID_CODE` and writes `otp_failed`, exactly as for a suspended
  account or a wrong code, and a session of it that survived is no session (`401`). Its
  `/otp/request` is unchanged (the code emailed can't be used) until the sweep finishes the
  deletion (alpha A33 review).
- **Local-dev mode** (cookie name `sid` without `Secure`/`__Host-`, `console` email provider, the
  `/__dev/*` routes) is enabled only when the *parsed* `PUBLIC_URL` has scheme `http` and host exactly
  `localhost`, `127.0.0.1` or `[::1]`. Any other `PUBLIC_URL` with these settings ⇒ refuse to start.
  This single `isLocalDev(config)` predicate is the only switch for all dev behaviour.

Note: Safari's 7-day cap on script-writable storage does not apply to `HttpOnly` cookies set by the
same-origin server or to home-screen web apps, so long sessions are expected to survive on iOS.
Verify on a real device during M2.

## 5. Onboarding: display name and age

- **Age**: the onboarding screen asks the user to confirm they are at least `MIN_AGE` (config, an
  integer ≥ 13, default 13; operators in GDPR countries may set 16). The confirmation time and the
  `MIN_AGE` in force are stored (`users.age_attested_at`, `age_attested_min_age`). If the operator
  later raises `MIN_AGE`, every user whose `age_attested_min_age` is below the new value is
  **re-prompted**: `needsOnboarding` is true again and they get `403 ONBOARDING_REQUIRED` on the
  gated endpoints below until they confirm, but `onboarded_at` is never cleared, so the 7-day sweep
  never deletes them and their games carry on for the other players. Nothing else is collected
  about age. Children play through a parent's account (Q20), or, where the operator turns
  child profiles on, through a child profile their parent manages (§9); the privacy page says so
  (08 §5), and user-facing copy never markets the service to children.
- **"I'm under `MIN_AGE`"** is an explicit choice on the same screen (`POST /api/v1/me/under-age`,
  logged as `under_age_exit` without the email). It shows "Ask a parent or carer to sign in and
  play with you on their account." What happens next depends on the account:
  - **New account** (`onboarded_at` NULL): the account and its sessions are deleted at once, with
    no step-up code (04 §Account deletion, the short deletion). Invite emails to that address are
    suppressed and pending email seats for it become `inert`, so a child stops receiving
    invitations.
  - **Re-prompted account** (onboarded, re-prompted after a `MIN_AGE` rise): only **this session**
    is signed out; nothing is deleted. Children may be holding a parent's phone (Q20), so a child
    answering truthfully must never be able to delete the parent's account, and a stolen session
    must not skip the step-up for deletion (T5). The account holder can still delete the account
    through the normal step-up path (§7). The re-prompt copy addresses the account holder:
    "Please confirm you, the account holder, are `MIN_AGE` or older."

  An account that never completes onboarding (`onboarded_at` NULL) is deleted by the sweep 7 days
  after creation.
- **Display name**: prompted on the same screen. The screen warns: "Other players will see this.
  Don't use your full name." After onboarding it can be changed at most **3 times per 30 days**;
  each change is logged (`display_name_changed`), so a name can't be used as a rolling message
  channel. The same budget covers the user's AI accounts: renaming one, or creating one, uses one
  of the owner's 3 changes per 30 days (§8). A request that sets only the name while another
  request completes onboarding is judged as a name set before onboarding and isn't counted as a
  rename: an accepted residual, at most once per account (alpha A21 review S2-1).
- **Until onboarding is complete** (`users.onboarded_at` NULL) the account is invisible to other
  players: it is treated exactly like an unknown address when someone adds that email (§6.1),
  claims no invitations, and gets `403 ONBOARDING_REQUIRED` from the game list, game creation
  (a rematch included), accept, join-link lookup and join, creating or rotating a join link, the
  recent-players list, `add-player`, turning email nudges on, sending feedback, and from creating
  API tokens and AI accounts (05) — the **gated endpoints**, which also apply to a re-prompted user
  (alpha A21; `add-player` since A19 review S-2; join-link creation and email nudges since A21
  review S-5, S-1: either brings new people or new email to the account; feedback since alpha A28:
  someone not yet onboarded, or re-prompted, writes to the operator through the privacy page's
  contact instead). Everything that keeps existing games
  going stays open: reading them, moves, start, cancel, resign, decline, remove seat, revoking a
  link, and turning nudges off. Completing onboarding sets
  `onboarded_at` and claims email-invite seats (§6.4). The display name and the age confirmation
  may come in one `PATCH /api/v1/me` or in two, in either order; the request that leaves both
  done completes onboarding. A name set before then is not a rename (no budget used, nothing
  logged), and a re-prompted user sends the age confirmation alone.
- **Under-age exit and onboarding racing**: the short deletion applies only while `onboarded_at`
  is still NULL, checked in the same atomic batch that deletes; if onboarding completed first, the
  exit is judged again for the account as it now is (a re-prompt: this session signed out;
  onboarding no longer needed: `409 WRONG_STATUS`). Completing onboarding is judged the same way
  on the stored row, in the batch that writes the answers (`onboarded_at` set only while NULL and
  both answers are stored), so two requests each bringing one answer still complete it, and a
  request that finds the account gone (the exit won) answers `401` and claims nothing (alpha A21
  review S-2).

### 5.1 Display-name rules

- Normalise: Unicode NFC, trim, collapse runs of space separators to single spaces.
- 1–24 graphemes **and** ≤ 64 code points after normalisation; ≤ 2 combining marks per grapheme.
- Reject: control characters (tabs and line breaks included: refused, not collapsed), the
  Unicode line and paragraph separators (U+2028, U+2029),
  bidi override/isolate characters (U+202A–202E, U+2066–2069),
  zero-width characters (U+200B–200F, U+FEFF; the joiner U+200D only when it isn't between two
  emoji code points, so emoji sequences such as families and flags work), anything containing
  `://`, `www.` or `@`, anything
  that looks like a domain (`\p{L}\.\p{L}{2,}`, case-insensitive) or contains 7 or more digits anywhere, counted with separators ignored and after NFKC folding, so circled, superscript and full-width digits count too (`555 123 4567`, `5-5-5-1-2-3-4`, `①②③④⑤⑥⑦`; alpha A17 review S-4, S2-4; applied when a name is set, never to stored names),
  and (case-insensitively) the configured `APP_NAME`, "admin", "support", "official", "staff".
  (Discourages spam via invite emails/push and impersonation.)
- Not unique. The UI disambiguates where needed (e.g. "Sam (2)" is *not* done; instead the start-game
  screen shows the email you typed, and the game list shows display names only).

## 6. Starting games and invites

Seat filling and the lobby are defined in 02 §4; this section covers identity and abuse rules.

1. **Adding players never reveals whether an email has an account** (Q3). The creator adds
   invitees by email or from past opponents (`userId`, which must be a past opponent). Each email is
   normalised and validated; the creator's own address → `CANNOT_PLAY_SELF`. Every other valid
   address gets a seat and an identical response (05 `POST /api/v1/games`):
   - an onboarded user → an invitation (§6.2), shown to them unless the pair has a block;
   - no account, or an account that hasn't finished onboarding → an email-invite seat (§6.3);
   - a block in either direction between that user and the creator **or any earlier invitee in the
     request or existing member** → an `inert` seat: never delivered, never claimable, expires with
     the lobby;
   - an address that resolves to a user **already added in the same request** (by `userId` or by
     another address) → an `inert` email-only seat with `user_id` NULL. Only literal duplicates (the
     same normalised address twice, or the same `userId` twice) are `INVALID_INVITEES`, so the
     response never confirms whose address it is.

   `userId` invitees are checked for blocks explicitly rather than relying on the past-opponent
   pair having been deleted. Only a block in either direction **between the creator and a `userId`
   invitee** fails the request, as `INVALID_INVITEES`, indistinguishable from "not a past
   opponent". A block between invitees (however each was added) or between an invitee and an
   existing member never changes the response: the later invitee in the request gets an `inert`
   seat, exactly as on the email path, so the response reveals neither whether a typed address has
   an account nor whether two other people have blocked each other.

   Picked (`userId`) invitees are seated before typed addresses, whatever their order in the
   request (alpha A12): "already added" and "earlier invitee" above always put a picked invitee
   before every typed one, so a typed address can only ever get the `inert` seat itself and never
   changes how a picked one is seated (which the creator would see, since an auto-join shows as
   `joined`). **A request that picks two or more past opponents makes every pick an invitation**
   (Q29, settled by alpha A23 with its option (e)): no pick is auto-joined, whatever its
   `whoCanAddMe`, so a block between two picks changes nothing the creator sees: the later one's
   invitation is `inert` instead of `normal`, and both show as invited. A request with a single
   pick may auto-join it (§6.2); its only block check is with the creator, which is refused as
   above. Nothing else the creator can observe differs either: an `inert` pick is counted toward
   the per-pair limits and the live-game cap exactly as a `normal` one (by (creator, `userId`)),
   never toward the inbound cap, and spends the shared invite-email caps only on the never-read
   `silent` counters, as every unmailed pick does (§6.6).

   To limit typo invites, the players step shows each typed address back for confirmation before
   Create ("Check the address: …"). A row that has never been `joined` never shows a name or user
   id to anyone, in any state: while it's `invited` the creator sees the address they typed (or the
   name of a past opponent they picked); after a decline or removal the creator, like everyone
   else, sees only the state (05 §Common types). Response time doesn't depend on the case (same reads and writes, emails
   sent via `waitUntil`, as in §3.2). Per-pair limits (§6.7) count an email invitee by its
   `emailId`, never by the user it resolves to.
2. **Who can add me to games** (`users.settings.whoCanAddMe`, set in Settings):
   - `pastOpponents` (default): people I've finished a game with (04 `past_opponents`) can pick me
     from their list and I'm auto-joined and notified (when I'm their only pick: a request picking
     two or more makes every pick an invitation, §6.1) (push "<creator> added you to a game" +
     realtime; when the game starts at creation and it's my turn, the one push says "<creator>
     added you to a game. Your turn.", 03 §7). Everyone else — including a
     past opponent who types my email — sends me an **invitation**. A game with AI seats or with
     AI assistance allowed is always an invitation too, so I see the AI setup before I'm in
     (02 §4).
   - `nobody`: every game is an invitation, even from past opponents.

   Decision (alpha A12 review S2-2): a creator who picks someone whose setting is `nobody` sees that
   seat as invited rather than joined, which reveals that person's global preference to their past
   opponents. That is acceptable: it says nothing about an address or a block, and Q29's
   settlement (every pick an invitation when a request picks two or more) hides it in group games.

   (There's no "anyone" setting: adding by email must never auto-join, or the creator would learn
   that the address has an account.)

   An invitation is an `invited` seat with my `user_id`. It shows under *Invitations* in my game
   list with an in-app badge and a realtime update, plus a generic push that names nobody ("You
   have a new game invitation"), at most one per recipient per day — never the inviter's display
   name, the game or anything else they chose. If I have email nudges on,
   I get at most one email per invitation: a fixed "<Display Name> invited you to play <game name>"
   template (for a game with a child profile, "You have a new invitation to play <game name>",
   naming nobody, §9.10), sent via `waitUntil` when the invitation is created (a claim sends only the push,
   below), category `nudges`
   (unsubscribe turns nudges off), counted toward the instance-wide invite-email cap (08 §4), never
   for `hidden` or `inert` invitations. I accept (`joined`) or decline; the invitation screen also
   offers **Block**. Invitations expire with the lobby.

   Precisely (alpha A20). An invitation here is a `normal` `invited` row with a `user_id`: a typed
   address of an onboarded user, a past opponent picked when their `whoCanAddMe` is `nobody` or the
   game allows AI assistance (02 §4), or a claimed email-invite seat (§6.4).
   - **The push** is sent in the background after the response, on alpha A8's sender (03 §7): body
     "You have a new game invitation.", `url` `/` (the game list, where *Invitations* are), `tag`
     `invitation`, so one notification stands for however many arrived. It reads the game when it
     is sent and pushes only to invitees whose row is still a `normal` invitation in a `lobby`. The
     daily limit is a counter per recipient in the fixed UTC day (`INVITATION_PUSHES_USER_DAY`,
     08 §4), taken in the background only for a recipient with a live subscription and only the
     first one in the day is sent; nothing in the request reads or writes it, so it says nothing
     to a creator (Q3).
   - **The email** (`invitationNudgeEmail`) goes only to an onboarded human with
     `settings.emailNudges` true and `email_id` set, not suspended or being deleted, whose address
     has no `email_suppressions` row of any reason (an `unsubscribed` row is the address's own
     "don't send me invites", which this email is). Turning email nudges on in Settings is the
     holder's own opt-in and deletes their address's `unsubscribed` row, never a `bounced` or
     `complained` one (review A20-P-3, 04). Subject and first line: "<Display Name>
     invited you to play <game name> on <APP_NAME>"; then a link to `PUBLIC_URL` (the invitation is
     in the game list), why it was sent, and the Settings link and the `nudges` one-click
     unsubscribe with its headers (05 §Email links); never the game's id, options, state or other
     players, nor any address. For a typed address it is built, counted and scheduled exactly like
     the invite email (§6.3, §6.6): "may be mailed" in §6.6's tiers covers this email too, so it is
     sent only when the inviter's caps, the per-address cap and the instance-wide cap all passed,
     and `invites.sent_at` records it. Strangers' invitations can use up a nudged user's 3 in 30
     days, so a later invitation sends no email; the push still arrives (accepted residual F-24,
     review A20-S-3). A picked invitee isn't a typed address: it counts nothing
     toward the inviter's caps, and the shared caps under its real keys (its `email_id`) only when
     it may be mailed, the `silent` counter otherwise, so the work doesn't depend on its setting.
   - A claim (§6.4) sends the push, never the email: the seat's one email was the invite email
     decided when the game was created (§6.3), so "at most one email per invitation" holds and no
     cap is passed twice.
3. Email-invite seats: `game_players.invite_email` set, `user_id` NULL, state `invited`. The game
   stays in `lobby` until all seats are joined or the creator starts it (02 §4). The invite email
   uses a fixed template, with no user-supplied free text other than display name:
   *"<Display Name> (<inviter email>) has invited you to play <game name> on <APP_NAME>."* + the turn
   timeout + how long the invitation stays open (the lobby's 14 days) + how to join (sign in at
   `PUBLIC_URL` with this address: a link to `PUBLIC_URL` that carries nothing else, a sign-in code
   by email, a display name, then the invitation waits in the game list) + short "how to add to
   your home screen" + one-click unsubscribe ("Don't send me invites again", 05 §Email links:
   purpose `invites`, the address's `emailId`, with the `List-Unsubscribe` headers). The subject is
   *"<Display Name> invited you to play <game name> on <APP_NAME>"*. Nothing else about the game:
   never its options, state or other players (alpha A17). Until turn timeouts exist (they aren't in
   the alpha, 10) the email leaves the turn timeout out rather than promise a limit nothing
   enforces. It is built for **every** typed address (the same work whatever the address turns out
   to be, §6.1) and sent via `waitUntil` after the response, only for an email-invite seat with
   `normal` delivery whose address isn't suppressed (any reason, 04 `email_suppressions`) and
   that passed every invite cap (§6.6). A seat the inbound cap made `hidden` (§6.7) is never
   mailed, exactly like a suppressed address (review A17-P-1): it would otherwise reach the person
   with no badge and no list entry to match. The seat is created either way. The `invites` row's
   `sent_at` is set by that background task once the sender has accepted the email, never before
   the response; a failed send leaves it NULL.
4. When a user **completes onboarding** (not merely verifies a code), every `invited`, non-`inert`
   email seat with matching `invite_email` in a `lobby` game where they hold no other row is
   claimed (guard, version check and retries in 02 §4): `user_id` set, `invite_email` kept for the
   creator's view until accepted. The seat becomes an invitation for the new user ("Sam invited you
   to play — Accept / Decline"), with the same checks as a new invitation:
   - the full §6.1 block rule against the creator **and every other row** in the game (a block in
     either direction → `inert`);
   - the inbound cap (§6.7; over it → `hidden`). The cap is counted once, when the game is created
     and for every typed address (§6.7); the claim reads the `delivery` stored on the seat then,
     and counts nothing again.

   An `inert` seat is never claimed and never becomes deliverable.

   A claim is a row-level update, not a game transition (02 §4): it doesn't bump the game version,
   sends no realtime event to other members and changes nothing the creator sees. The sweep (03 §8)
   also claims any matching seat it finds for an onboarded user, which covers a game created while
   the invitee was completing onboarding and any claim that failed.

   Precisely (alpha A17): the `PATCH /api/v1/me` that completes onboarding claims before it
   answers, so the new user's game list already shows the invitations (unread: the row keeps the
   `last_seen_version` of -1 it was created with). It claims at most a per-runtime number of seats,
   oldest lobby first (Node 50, the Worker 8, sized by the Worker's per-request query budget,
   09 §3; review A17-S-5); the sweep's claim step claims any beyond that on its next runs (03 §8),
   so an address with more seats than the cap gets the rest within a sweep or a few. A claim
   that fails there is logged by error class and never fails onboarding; the sweep claims it
   later. A lobby at or past its expiry is never claimed into (it is about to expire, 02 §4). A
   claim that makes a `normal` invitation sends the claimant the generic invitation push (§6.2;
   alpha A20), in the background after the
   onboarding response or from the sweep, and never the invitation email. At onboarding the
   claimant has usually just signed in and has no push subscription yet, so that push is normally
   a no-op (review A20-P-6); the sweep's claim is the one that usually reaches a device.
5. Lobbies expire 14 days after creation → `expired`. When an email seat reaches any terminal
   state (accepted, game expired/cancelled/started without it, removed or declined), `invite_email`
   is cleared — we don't retain addresses the creator typed (the `invites` table keeps only the
   `emailId`).
6. Invite limits (abuse/spam control):
   - **Email invitees per creator**: 10 per day and 5 per hour (08 §4), counted for every typed
     email whatever it turns out to be, so the limit reveals nothing. Over the limit the
     whole request is `429` and nothing is created.
   - **Invite emails** (to email-invite seats: no account, or one that hasn't finished
     onboarding; and, since alpha A20, the invitation email to a user with nudges on, §6.2): per
     inviter 5 / day and 20 / 30 days;
     accounts younger than 7 days **that have not yet completed a game** (have no past-opponent
     row, §6.9: a finished game in which both players acted) get 2 / day; per target
     address 3 invite emails / 30 days across all inviters (counted in `rate_limits` keyed by the
     email HMAC, so the count survives invite deletion); instance-wide caps in 08 §4. Over these
     limits, and for suppressed or `hidden` seats (§6.3), the seat is still created but **no email
     is sent** — the response doesn't change. They are counted in two tiers, the same way for
     every typed address (alpha A17 review S-1):
     1. the **inviter's** caps (a day, 30 days, the new-account rate) count **every** typed address
        as one attempt, whatever it resolves to — an onboarded user, no account, an un-onboarded
        account, a suppressed address, a `hidden` seat — so how much allowance an address uses up
        reveals nothing about it, and the inviter, the only one who can observe these caps, learns
        nothing from them. Inviting existing players by address therefore uses up the inviter's
        invite-email allowance too;
     2. the **shared** caps (per target address, instance-wide) count under their real keys only an
        address that may be mailed (an email-invite seat with `normal` delivery, not suppressed;
        since alpha A20 also a `normal` invitation of a user who gets the invitation email, §6.2)
        and passed the inviter's caps; every other address adds 1 to the never-read `silent`
        counter of each instead (§3.2), so addresses that would never be mailed can't spend another
        address's or the instance's budget;
     3. the email is sent only when every cap passed, and never once the instance-wide cap has
        been crossed in the current fixed UTC day: from its crossing (marked when its alert is
        logged) to the end of that day nothing is sent, whatever the sliding estimate says
        later, so an instance held at the cap answers a probe at most about once a day
        (review A17-S2-1; the residual is accepted risk F-20).

     Every typed address therefore writes the same number of counters and schedules the same
     background task. Known residual (review A17-P-13): for a mailed address the per-target row
     is typically inserted, while an unmailed one updates the long-lived `silent` row, so the
     database work differs as an insert differs from an update; nothing of it is visible through
     the API, and the statistical timing suite covers the timing class (ADR 0006). The background
     task's own work differs by address too (an email sent or not; since alpha A20 the invitation
     push and its daily counter): on Workers it runs in the request's `waitUntil`, after the
     response; on Node it shares the server's event loop, so a creator's next request can wait a
     little longer behind a send than behind nothing. That residual (review A20-S-6) needs the
     creator to time their own following requests against an email provider's or push service's
     latency; nothing of it is in any response.
7. Game creation is also limited per pair (5 / day) and per user (30 / day), so a harasser can't
   spam declines-and-recreate. A **pair** is (creator, `userId`) for a picked past opponent and
   (creator, `emailId`) for every typed address, whatever it resolves to, so these limits (and the
   per-pair cap on `lobby`/`active` games, 05) behave the same for every address (Q3).
   **Inbound cap**: a user receives at most **1 invitation per day from any one creator** who
   isn't a past opponent, and **3 per day in total** from such creators. Over the cap the
   invitation is created with `delivery = hidden`: it goes to a collapsed *Hidden invitations*
   list (no badge, no push, no email), where the user can still accept or decline it, and it
   expires with the lobby. Since alpha A20 (review S-1, which fixes F-17) the cap counts **live
   invitations**, not creations: the `invites` rows for the target's `emailId` in games created
   in the last 24 hours, from creators who aren't past opponents of the user the address belongs
   to. The per-creator count takes the creator's rows of any delivery but `inert`; the total takes
   `normal` ones. A row stops counting when its lobby ended unplayed (`cancelled`, `expired`, or
   `declined` by someone else) or its seat was `removed`, so throwaway lobbies can't push a real
   invitation into *Hidden*; the target's own decline keeps it counting, so declining doesn't
   invite a re-invitation, and so does a game that started. Each `invites` row has its seat's
   `game_players.id` as its id (04), which is how a removal is seen. It is one read per typed
   address, the same statement whatever the address resolves to (a placeholder user when there is
   none), and writes nothing (Q3). The read isn't serialised with the insert, so creations racing
   for one target all read the same count: one stranger racing their own creations can get up
   to the pair limit (`GAMES_CREATED_PAIR_DAY`, 5 a day) of `normal` invitations to that target,
   and any number of strangers can race at once. The notices stay bounded (one invitation push a
   day, 3 emails to an address in 30 days); only the target's list grows. Serialising the check
   inside the create batch is M4's (10; review A20-P2-2, S2-1). The creator sees "Invited" either
   way. Active game caps (05) count only games a user *created*, so other people's games can never
   lock a user out of creating their own.
8. **Join links** (for groups, and for players who'd rather share a link in a group chat than type
   emails):
   - Created by the creator for a `lobby` game's open seats (seats not held by an `invited` or
     `joined` row); token = 128-bit random, stored only as SHA-256. The URL
     `PUBLIC_URL/join#<token>` carries the token in the fragment, so it never reaches server or
     proxy logs. It is shown only in the create/rotate response; afterwards the lobby shows "link
     active until …" with Rotate and Revoke.
   - Valid until the game starts, the creator revokes/rotates it, the lobby expires, or 7 days —
     whichever is first. Revocation or expiry never ends the lobby by itself (02 §4).
   - While a link is live, or once anyone has joined through one, the game never starts
     automatically: the creator sees who joined and presses Start (02 §4). Whether a game starts by
     itself is judged only in the transition that accepts an invitation (a join through a link never
     starts one); revoking or rotating a link, or its expiry, is no transition and never starts a
     game, which then waits for the creator's Start or the next accept.
   - Joining requires being signed in and onboarded. A signed-out visitor signs up via OTP; the page
     keeps its own path and fragment in `sessionStorage` (only same-origin `/join` paths are
     accepted) and returns there afterwards. After reading the fragment the page calls
     `history.replaceState` to plain `/join`, so the token doesn't linger in the tab's session history
     (the browser's own history database may still have recorded the visit: an accepted residual,
     docs/security/findings.md F-23), and it
     clears the `sessionStorage` entry after a successful join or a `404`. Nothing ever joins
     automatically: the user always taps **Join**.
   - Refused with the indistinguishable `404` if the joiner has a block in either direction with the
     creator **or anyone else holding a row in the game** (joined, invited, declined, left or
     removed alike, 05), if they declined or left this game, or if the creator removed them from
     it: a removal sticks across links, so no join link brings them back, neither a rotated one nor
     a new one after a revoke or expiry (the creator can play with them in another game:
     cancel this one and create a new one, inviting them by address or as a past opponent; alpha
     A18 review S-3). A user who already holds a `normal` or `hidden` invitation in
     the game accepts it by joining (`joined_via = invitation`); an `inert` row is never accepted, and
     its holder gets the same `404`. The checks read the same rows for every outcome, so the
     answer's work doesn't say which reason refused it.
   - A link join counts only against the joiner's own limits (lookup/join per user and per IP,
     08 §4), never against the creator's game caps.
   - The link reveals the game type, options, creator's display name and **joined** players'
     display names to anyone signed in who has it — the UI says so when creating one, and suggests
     sharing it only with people the creator knows.
9. **Past opponents** are recorded when a game finishes, for pairs who both took at least one
   action (04 `past_opponents`). A player who joined through a link is never recorded automatically;
   on the finished screen the creator is asked "Add <name> to your players?" and only a yes records
   creator ↔ that player, never the other players. So a forwarded link can't turn a stranger into
   anyone's past opponent without the creator's say-so. A pair with a block in either direction is
   never recorded — not at the finish, not through that question (`canAddPlayers` still lists a
   blocked link joiner, so the prompt reveals nothing, but `add-player` is then a silent `204`
   no-op that writes no pair; what follows it can still show the block, an item open for M4 in
   08 T20) — and blocking someone deletes the relationship both
   ways. A test asserts that no `past_opponents` row ever exists for a blocked pair (04 invariant 6).
10. **Blocks** apply between every pair of users in a game: they're checked when seats are added
    (§6.1), on every accept, on join, at a claim (§6.4), and again at start (02 §4). You can block
    anyone who is a past opponent or whose row in a game with you has been joined (05 §Blocks: a
    row never joined never counts, Q3), from a lobby (07). Blocking deletes the past-opponent pair
    both ways (§6.9). Games already under way carry on: a block never changes an `active` or ended
    game.

    In the same batch, every open invitation the person blocked holds in a lobby you have joined
    (or created) becomes `inert` (alpha A23 review S-2): a versionless row write listed in 03 §5.2
    (no version bump, nothing for the creator or other members to see, since the three deliveries
    look alike), so for them the invitation is gone exactly as if they had been removed, and it can
    never be accepted. Where you are only invited yourself, nothing changes yet (review P2-2):
    your own accept, or your link join, makes their open invitation in that game `inert` in its
    own transition (review S3-1), so whichever of you accepts second finds the game gone, as after
    a Remove; if they accept first, your accept's check finds the block and declines yours.

    Then, where you can already tell their row is theirs (their row has been `joined`, which the
    lobby shows by name, or you created the lobby and picked them by `userId`): if you created the
    lobby, their seat is removed; otherwise your own seat is declined. Each is written exactly as
    the creator's Remove or your own Decline would be (02 §4: its own transition, the same state and
    version bump, and the lobby can end `declined` the same way). It is declined rather than `left`
    even for a joined seat, because the lobby's own Decline is how a joined player leaves today
    (07 §1) and a `left` row would mark the block. Where the other person holds only an invitation
    you can't attribute, nothing visible changes: acting on it would tell you who that row is, and
    a creator would learn which typed address is whose (Q3). Where the call's per-runtime lobby
    limit left an effect unwritten, the lobby's next Start or accept writes it first, as its own
    transition by you (your Decline) or by you as creator (your Remove), and that Start or accept
    answers `409 STALE_GAME` with nothing of its own written (02 §4 step 1, review S2-3). A join
    link refuses either of you; its batch's guard checks joined members only, since an invited row
    is kept apart by its own accept check (review P2-10).

    What can still be noticed (accepted residuals, F-26, 08 T20): the past-opponent pair is gone,
    so each disappears from the other's "People you've played" and a pick between them is
    refused, which tells the one who didn't block that the other did; and when you block, from
    their invitation, a past opponent who invited you by typing an address, the pair's
    disappearance also tells them that address reached your account. Blocking several co-members
    at once declines several lobbies at once, a pattern a creator who shares them could notice.
    Two people comparing what they see (a join link, an invitation that vanished) can infer that a
    block involves one of them (as T24). An accept that races a block reads as an invitation gone,
    like a Remove. Unblocking lifts the block only: deleted pairs stay deleted and `inert` seats
    stay `inert` (alpha A23).

    With child profiles (§9): a block by or of a managing adult applies to their children, a
    block between two linked adults deletes their household link (§9.6), and a block makes every
    live household request between the two `inert`; a child may block, never unblock, and its
    managing adult blocks and unblocks for it (§9.9); an unblock by an adult who manages a child
    profile is an **adult** action with the household step-up (§9.2); the holder of a household
    request may block its sender from the request (05 §Blocks).

11. **Rematch** (alpha A15, 05 `POST /api/v1/games/:id/rematch`). Any player of a `finished` game
    may ask for its rematch; it is created as if they had picked every other player of that game by
    `userId` in `POST /api/v1/games`, so every rule above applies to it unchanged (the past-opponent
    and block checks of §6.1, `whoCanAddMe` of §6.2, the limits of §6.7) and nothing is checked
    differently. Everyone involved already shared that game and knows who else played, so no
    address is ever involved and no address-to-account link can arise. What each caller can observe:
    - **Not a player of the game** (never seated, or a stranger guessing ids): `404 NOT_FOUND`, the
      same code, body and reads as `GET /api/v1/games/:id` gives a non-member, before anything is
      created or counted; only the per-user write limit every write counts applies. It never says
      whether a rematch exists.
    - **A player whose fellow player has since blocked them, or is suspended or being deleted, or
      joined by link and was never added**: `400 INVALID_INVITEES`, before any limit is counted —
      exactly what picking that person in `POST /api/v1/games` answers, for every one of those
      reasons alike. It reveals nothing new: the same person has already left (or never joined) the
      caller's "People you've played" list (`GET /api/v1/players/recent`), for the same set of
      reasons. So in a game with a link joiner only its creator can start the rematch, and only
      after adding them (§6.9): adding pairs the joiner with the creator alone, by design, so
      every other player's rematch stays `INVALID_INVITEES`, and so does the joiner's own while
      the game has another player who isn't their past opponent (alpha A19).
    - **A player whose fellow player's account was deleted, or who never acted in that game**
      (declined, or resigned or timed out before a first action): that person isn't carried over,
      and the rematch has one seat fewer. When too few people remain for the game, the answer is
      `409 REMATCH_UNAVAILABLE`, before any limit is counted. Both depend only on what every player
      of the finished game already sees: "Deleted player" on its finished screen, and who acted in
      its public history.
    - **The rematch itself** is shown to every player of the finished game (`rematch`, 05), with
      only their own place in it: joined, invited, or neither. A rematch that ended unplayed
      (any declined ending, or cancelled or expired before any action, but never an operator's
      cancel; 04 `rematch_game_id`) shows as no rematch (`null`) and may be replaced;
      its status is one every member of it saw, and any player could have pressed Rematch anyway. An `inert` invitation (a block
      between two carried-over players, the later of them seated so, Q29) shows to its holder as
      `none` from the moment the rematch exists, like any row that gives no access, so they are
      offered no Accept that would fail; to them it reads like an immediate Remove. The other
      players see their row as invited, as for every invitation (Q29, alpha A23). The holder can
      still learn of the rematch from the other players, and that they aren't in it: the residual
      of people comparing answers (08 T24).
    - Status codes, error codes, caps and their timing class are those of `POST /api/v1/games` (and
      of `POST …/accept` for the accept), whatever the other players' states. Two simultaneous
      presses yield one game; the loser's own daily creation counters were already counted (its
      own limits only, bounded by the write limit), an accepted cost.

Privacy note: with Q3 resolved, signed-in users can no longer learn whether an address has an
account from anything the server does on its own: responses, timing, limits, the lobby display,
removals, claims and hidden or inert delivery all look the same. The remaining signals need a real
person to act: someone **signs up** with the address and then **accepts** (the seat gains a name)
or **declines** (only an invitation can be declined, never an email-invite seat). These are accepted
residuals (08 T4).

## 7. Step-up: account deletion, tokens, admin

Some actions need proof that the account holder is present, not just a session: a fresh code sent
to the account's email (same OTP machinery and limits as sign-in, purpose-bound challenges, 04
`otp_challenges.purpose`). A stolen session alone can't do any of them.

- **Account deletion** (purpose `delete_account`): the client requests a code
  (`POST /api/v1/me/delete/otp`), then calls `DELETE /api/v1/me { code }`. Then → 04 §Account
  deletion. Sends a confirmation email afterwards, counted toward the instance-wide OTP email caps
  (08 §4.2); over either cap the confirmation is skipped, since it only informs, and the account is
  deleted all the same. Immediate and irreversible (no grace period in v1); backups age out per the
  documented retention (09 §4). The confirmation may come before the sweep finishes a deletion
  the request couldn't (an adult whose children's games take longer, 04 §Account deletion): the
  account is unusable from the request on, sign-in included.
- **Creating an API token** (purpose `token_create`, §8): the code is sent with the create
  request.
- **Creating an admin token** (purpose `token_admin`, §8, 05 §Admin API): a separate purpose, so a
  code obtained for one action can't be used for another.
- **Child profiles** (purposes `child_create`, `household` and `child_pair`, §9.2): adding a child
  profile; sending or approving a household link, letting a child play through one, unblocking by
  an adult who manages a child, and renewing the consent for a child; making a pairing code. A verified code of any of the three opens
  a 10-minute household step-up window on that session, and a sign-in in the last 15 minutes
  stands in for the `child_pair` code (§9.2).

Each purpose has its own email template that **names the action** ("Your code to delete your
account", "Your code to create an API token", "Your code to create an ADMIN token — if you didn't
ask for this, someone may be using your account"), distinct from the sign-in email, so a phished
code request is recognisable. Step-up code requests have their own rate limits (08 §4). There is no
cookie-based admin step-up in v1: admin access is by admin token only.

## 8. API tokens and AI accounts

Personal API tokens let a person's own tools — scripts, an MCP server, an AI agent (02 §9) — use
the public API without a browser session.

- **Format:** `ym_pat_` followed by an id and 256 random bits (base62), e.g.
  `ym_pat_<id>_<secret>`. The fixed prefix lets secret scanners recognise a leaked token: the project's gitleaks config includes a rule for it (CI and pre-commit, 11 §6). GitHub's and GitLab's own push protection won't recognise it unless the prefix is registered with them (GitHub's partner programme, or a GitLab custom pattern on a paid tier), so we don't rely on them.
- **Storage:** only `HMAC-SHA256(K_token, secret)` with the HKDF subkey `token/v1` (09 §1.1),
  compared in constant time after looking up the id. The token is shown once, at creation.
- **Creation:** in Settings, session only, by an **onboarded** user (not re-prompted, §5), with a
  `token_create` code (§7). The user picks a name (display-name rules, §5.1; the name is
  HTML-escaped in emails and never put in a subject line), scopes and an expiry of 1–365 days. At
  most 10 live tokens per account.
- **Scopes** (05 §Token scopes): `read` (always included); `play` — act on seats the user already
  holds (actions, resign, decline, seen); `games:create` — create and manage games the user
  creates, naming only past opponents and their own AI accounts, **never email invitees**; `join` —
  join links and accepting invitations. The app offers `read` + `play` by default and explains that
  an assistant should never need the other two. **`admin`** is exclusive: a token with it has no
  other scope, is for an admin acting as themselves only, expires within 1–30 days, needs a
  `token_admin` code, emails **every** admin when created, and is recorded in `admin_audit`.
- **No token acts as a child profile** (§9.5), and a token can't create a game with one
  (§9.7).
- **What a token can't do:** create or revoke tokens, change settings or display name, manage
  sessions, push subscriptions or blocks, onboard, or delete the account. Those are session only
  (05 §Conventions).
- **Use:** `Authorization: Bearer …`. Bearer requests don't need `Origin` (they can't be forged
  cross-site) and must not also carry a session cookie. Per-token rate limits (08 §4) apply on top
  of the account's limits; `last_used_at` is updated at most once a minute. An unknown, expired or
  revoked token gets `401 UNAUTHENTICATED`; failures are counted per IP bucket like failed
  sign-ins.
- **Revocation:** from Settings at any time, by logout-all (when chosen, §4), by suspension
  (05 §Admin API) and by account deletion. Revocation takes effect on the next request; tokens hold
  no socket (WebSockets accept cookies only).
- **Notifications:** creating a token sends the account an email ("A new API token '<name>' was
  created for your account") so a hijacked session can't quietly mint one.

**AI accounts** (02 §9.2) are users with `kind = agent` and no email. They never sign in: the only
way to act as one is a token its owner created for it (same rules as above; only `read` and
`play`). Display-name rules (§5.1) apply, and the app shows it as "<owner>'s AI <name>" with a badge
wherever the name is shown, so an agent can't pass as a person and everyone knows whose it is.
Creating AI accounts needs an onboarded owner and is limited per day; each creation counts toward
the owner's rename budget (§5), so deleting and recreating agents can't be used to cycle names.
An AI account's tokens are refused (`401`) while its owner isn't onboarded (a new or re-prompted
owner, §5); its own onboarding state is derived from its owner's. An AI account is treated as its owner for block checks,
and can't be invited, picked, added or link-joined by anyone (§6). Owners see their agents'
tokens and games in Settings. An AI account is created already onboarded (`onboarded_at` set, no age
confirmation of its own — its owner's applies), receives no pushes or emails, and is suspended
and deleted together with its owner.

## 9. Child profiles

Alpha A30 (spec; built by A32–A38, 10). A **child profile** is an account without an email
address, created, named, signed in and deleted by an adult account (its **managing adult**), for a
child too young to have an account of their own. It replaces "children play through a parent's
account" (§5) on an instance whose operator turns it on. Q20 records the decisions and the open
legal points; every point marked **LEGAL** below is the owner's legal representative's to settle,
and the spec carries the recommended default until then (built where 10 says so; until then the
privacy page claims only what is built, 08 §5).

Terms: a **household** is one adult account and the child profiles it manages. A **household
link** is a mutual approval between two adult accounts; each adult then chooses which of their own
children may play through it (§9.6). There is one managing adult per child profile; a second
parent is a separate household, linked like any other, through which the managing adult lets
exactly the children they choose play.

**Known limit**: an older sibling with an account of their own (at least `MIN_AGE`, under
`ADULT_AGE`) isn't part of the household and can't hold a household link, so they can't play with
a younger sibling's child profile. A later item (10 §Later), not designed here.

### 9.1 The operator setting

- `CHILD_PROFILES` (09 §1, default `false`) adds or removes the feature's **entry points**. With
  it off, nothing changes for anyone who manages no child profile (MUST, tested):
  - every route of §9 (05 §Households and child profiles, `POST /api/v1/auth/pair`,
    `GET /api/v1/players/household`) answers the `404 NOT_FOUND` an unregistered path gets, except
    the routes kept below for an adult who manages child profiles;
  - `PATCH /api/v1/me` refuses `adultAttested` and `POST /api/v1/me/step-up/otp` refuses the §9.2
    purposes with `400 BAD_REQUEST`, as for any unknown field or value;
  - `GET /api/v1/config` has no `childProfiles` field and `GET /api/v1/me` no `adultAttested`
    field; the web app shows no household screen, pairing page or child copy, and the under-age
    exit (§5) reads exactly as today;
  - a child profile can't be picked (`400 INVALID_INVITEES`, like anyone who can't be picked).
- **A game with a child keeps its rules whatever the setting** (MUST). Every rule that constrains
  a game with a child (§9.7 rules 1–8, the block extension of §9.6, 04 invariant 8) applies
  whenever the game has a child's row, with the setting on or off: the setting removes entry
  points only, never a rule about a game a child is in. So with it off such a lobby still gets no
  join link, its accept and Start still re-check allowed(), a finish still writes no past opponent
  for a child, and no push goes to a child's subscriptions.
- **Turned off after child profiles exist**, the profiles, links and games stay in the database
  untouched. A child profile's session counts as no session (`401`; the session row and its cookie
  are kept, not cleared, so the device is still paired when the setting is back, and the refused
  requests don't refresh it, §4), so a child's seat takes no action and its games wait at its
  turn as for a suspended player (turn timeouts, once built, apply, 02 §4); the other players can
  leave or resign as always. A managing adult (`GET /api/v1/me` then says
  `managesChildren: true`) keeps a reduced Settings › Household
  (07 §1) and its routes, which answer as with the setting on: the list of their children
  (`GET /api/v1/household/children`), a child's games and taking the child out of one
  (`GET …/children/:id/games`, `POST …/children/:id/games/:gameId/leave`), a child's devices and
  signing them out (`GET …/children/:id/devices`, `DELETE …/children/:id/devices*`), signing them
  all out with their own sign-out everywhere (`logout-all`'s `signOutChildren`, offered as with the
  setting on, §9.9), and deleting a
  child (`DELETE …/children/:id`, which resigns or leaves its seats, §9.11). So a family can always
  see and remove what is kept about their child, end a lost device's session before the setting
  comes back, and free the other players' games. These routes
  answer the `404` above to an adult who manages none. An adult who manages a child profile can't
  unblock anyone while the setting is off (`403 NOT_ALLOWED`): the unblock would widen who reaches
  the child once it is on again, and §9.2's step-up can't be had meanwhile.
- `MIN_AGE` keeps its meaning (the minimum age for an account of one's own, §5), whatever the
  setting (LEGAL, Q20e). With the setting on, the under-age exit's message (§5) becomes "Ask a
  parent or carer to set up a child profile for you on their account." and nothing else about the
  exit changes.
- The audience statement (LEGAL, Q20g; recommended default): the instance is for friends and
  family, and child profiles are for children whose parent or carer has an account on it. No
  geofencing: nothing looks up where a request comes from.

### 9.2 The adult: age, consent and step-up

- **Adult confirmation.** Only an account that has confirmed it is at least `ADULT_AGE` manages
  child profiles or household links. `ADULT_AGE` (09 §1) is an integer, default 18, at least
  `ADULT_AGE_FLOOR` and at least `MIN_AGE`, checked at startup only while `CHILD_PROFILES` is on;
  `ADULT_AGE_FLOOR` is a constant in `@your-move/shared`, 18 until Q20a decides otherwise. It is a
  self-declaration like §5's (LEGAL, Q20a; recommended default: 18, self-declared):
  `adultAttested: true` in `PATCH /api/v1/me` stores the time and the `ADULT_AGE` in force (04
  `users.adult_attested_*`). Raising `ADULT_AGE` makes an adult whose stored value is below it
  confirm again before the next **adult** action; until then their children are paused (§9.5).
- **Which actions need it.** The **adult** routes (05 §Households) are the ones that add a child or
  widen who can reach one: creating a child, making a pairing code, sending or approving a link
  request, letting a child play through a link, and unblocking for a child (or, while they manage a
  child, for themselves, 05 §Blocks), and renewing a child's consent (below). They need an
  onboarded account that isn't re-prompted (§5), a current adult confirmation
  (`403 ADULT_CONFIRMATION_REQUIRED`), a current consent for the child concerned (below; except
  the renewal itself) and the household step-up (below). Renaming a child, changing its theme and
  turning its notifications on need an onboarded account that isn't re-prompted: an account that
  never finished onboarding and one re-prompted after a `MIN_AGE` rise (§5) both get
  `403 ONBOARDING_REQUIRED`, as on every other onboarding-gated route (alpha A21; decided in alpha
  A33's review, open-questions Q20 decisions). Everything else is open to the managing adult whatever their onboarding or adult
  confirmation: reading, deleting a child, signing out a device, unlinking, declining or
  withdrawing a request, taking a child off a link, a block, taking a child out of a game, turning
  notifications off. Restricting is never gated.
- **Gates per field, and ownership first.** A request that carries several changes (a `PATCH` of a
  child or of a link) takes the strictest gate among the fields it sends: `consent: true` or adding
  a child to a link is **adult**, a rename, a theme or `notifications: true` is onboarded, and
  `notifications: false` or taking a child off a link is open. Before any gate, every id the
  request names (`:id`, `:sessionId`, `:gameId`, `:userId`, each `childIds` entry) is resolved
  against the viewer's own household, links and requests, answering the route's `404` (or
  `400 BAD_REQUEST` for a `childIds` entry), so no gate's answer tells anyone about someone
  else's child.
- **Consent** (LEGAL, Q20b). Creating a child profile takes an explicit consent from the adult on
  one screen, not pre-ticked, which says at least: who runs the instance and how to contact them
  (`OPERATOR_CONTACT`); what is kept about the child (the display name the adult picks, their
  games and moves, the devices signed in and their browser type, a keyed hash of the IP address in
  security logs); why (to run the games; no advertising, analytics or sharing); who sees it (the
  people the adult allows, §9.6, and the adult); that the adult can see the child's games and
  delete the profile at any time, and what deletion removes (§9.11); and the adult's
  confirmation that they have parental responsibility for the child or the permission of the
  person who does. The request carries `consent: true` (anything else is `400 BAD_REQUEST`); the
  server stores the time and the server's own consent-text version (`CHILD_CONSENT_VERSION` in
  `@your-move/shared`, raised whenever the wording changes), never a client-sent one.
  - **A changed wording** is asked again per child: a child whose stored
    `child_consent_version` is older has `consentRequired: true` in
    `GET /api/v1/household/children`, and every **adult** route for that child answers
    `403 CONSENT_REQUIRED` until the adult gives it again (`PATCH …/children/:id` with
    `consent: true`, an **adult** action, which stores the new time and version). The child plays
    on meanwhile, and
    restricting stays open. Settings › Household shows the consent screen first while any child
    needs it.
  - Recommended defaults: the wording above in plain language; no confirming email ("email plus")
    unless the legal review asks for it, in which case it is a new email counted under the OTP caps
    (08 §4.2) and its own slice.
- **Step-up** (§7). Three new purposes, each with its own template naming the action and never a
  child's name (sent mail is kept by the provider, 08 §5). Because any of them opens the window
  below, each template and the code-entry screen also say "This code also lets that device make
  other changes to your household for 10 minutes. Never read it out or send it to anyone.":
  - `child_create`, "Your code to add a child profile": creating a child profile;
  - `household`, "Your code to change who your children can play with or renew your consent":
    sending or approving a household link request, letting a child play through a link, an unblock
    of §9.9 or 05 §Blocks, and renewing the consent for a child (`consent: true`, above);
  - `child_pair`, "Your code to sign a child profile in on a device": making a pairing code
    (§9.4).
- **The household step-up window.** Verifying a code of any of the three purposes opens a
  **10-minute** window on that session (04 `sessions.household_step_up_until`, set from the
  verification and never extended by use); inside it, every **adult** route needs no further code.
  Making a pairing code also needs none when the session was created by a sign-in code at most
  15 minutes earlier (`sessions.created_at`), which is the same proof of presence. Inside either,
  a `stepUpCode` sent with the request is neither checked nor used up, and opens no window
  (alpha A34 review P-9). Outside both, a
  request without `stepUpCode` answers `403 STEP_UP_REQUIRED` and one with a wrong, expired or
  other-purpose code `400 INVALID_CODE`, so the app knows when to ask.
- **Limits.** The purposes share the step-up limits (5 an hour, 10 a day per user, 08 §4) and the
  OTP email caps (08 §4.2). Worked through for an adult with three children, set up in one sitting:
  confirming their age needs no code; adding the first child needs one `child_create` code, which
  opens the window; adding the other two, making three pairing codes and sending a link request to
  the other parent all fall inside it. Later, once the other parent has approved, letting the
  children play through that link takes one `household` code. That is two code requests, against
  5 an hour; a mistyped code can be typed again within §3's attempts, and an expired one costs one
  more request. Approving a request received costs one code, or none inside a window.
- These are the actions that let someone new reach a child, so a stolen adult session can't take
  any of them without the adult's mailbox, except inside a window or 15 minutes of a sign-in that
  the thief happens upon, or by talking the adult into reading out a code (08 T34 records these
  residuals).

### 9.3 Child profiles

- A child profile is a `users` row of `kind = 'child'` with `owner_user_id` its managing adult, an
  onboarded, adult-confirmed human; no email, `email_id`, age confirmation or password of any kind
  (04). Nothing else is collected about the child: no age, birth date, real name, photo, school or
  location (LEGAL, Q20h: recommended default, collect no age band either).
- **Created** by the managing adult in Settings (`POST /api/v1/household/children`, session only,
  **adult**): a display name and the consent (§9.2). At most 6 live child profiles per adult
  (`LIMIT_CHILDREN_PER_ADULT`), and child names (creations and renames together) at most 6 per
  30 days per adult (`LIMIT_CHILD_NAMES_30D`, 08 §4), so names can't become a message channel; the
  count and the insert are one guarded statement, so concurrent requests can't pass the cap. It is
  created onboarded (`onboarded_at` set), like an AI account.
- **Display name**: picked by the adult, checked by §5.1. The screen warns: "Other people in your
  household and in households you let your child play with will see this name. Don't use your
  child's full name." A child never sets or changes their own name.
- **Settings** of a child (`users.settings`, changed by the managing adult, never by the child
  except `theme`): `notifications` — whether the child's devices may receive push notifications
  (default `false`, §9.10); `theme` (07 §5). Who the child plays with is chosen per household link
  (§9.6), not here.
- **Who manages it**: only its managing adult. There is no second manager, no transfer and no
  shared management in this milestone (Q20c): two managers could undo each other's choices about
  who may reach the child (an ex-partner case, 08 T39), and one owner is the smaller design. Another
  adult reaches the child only through a household link on which the managing adult lets the
  child play. Moving a child to another adult is: the new adult creates a profile, the old one is
  deleted.
- **Deleted** by the managing adult at any time (`DELETE /api/v1/household/children/:id`, no
  step-up: removing is always allowed), and with the managing adult's own account (§9.11). The
  adult is then emailed "A child profile was deleted from your household. If this wasn't you, sign
  in and check Settings › Household." (no name; counted under the household notice cap, 08 §4.2,
  and skipped over it, since it only informs; never sent while the adult's own account is being
  deleted).

### 9.4 Signing a child in: pairing codes

**Decision (Q20d): an adult-generated pairing code, typed on the child's device, never emailed.**
The household-profiles proposal's alternative, one code per profile in the sign-in email, fails
§3: N codes in one email either break the cap of 3 live challenges per address or need N-fold
challenges, each wrong guess is then tested against N codes (N-fold guessing odds against the same
budget), the subject line can carry only one code for autofill, and the email shows the
household's size to anyone with the inbox. It also needs the child's adult to read their mail
every time. A pairing code is made by an adult who is already signed in, works on a device with no
mail app, and lets the adult see and revoke every device a child uses.

- **Making one**: the managing adult asks for a code for one child
  (`POST /api/v1/household/children/:id/pairing-code`, session only, **adult**, with the
  `child_pair` step-up, a window or a recent sign-in, §9.2). At most one live code per child (a new
  one replaces it) and 20 a day per adult (`LIMIT_PAIRING_CODES_USER_DAY`). Writes
  `child_pairing_code_created`.
- **The code**: 10 characters of Crockford base32 (`0–9`, `A–Z` without `I`, `L`, `O`, `U`), 5
  bits each from the CSPRNG, so 50 bits, shown once as two groups of five (`K7Q2M-9XH4P`). Valid for
  **10 minutes**, **single use**. Stored only as `HMAC-SHA256(K_pair, code)` with the HKDF subkey
  `pair/v1` (09 §1.1), which is also how it is found; never logged, never in a URL, never emailed.
- **Typed, not scanned.** There is no QR code in this milestone: scanning opens the system browser,
  which on iOS is not the home-screen app's cookie jar (§1), so it would sign in the wrong context.
  The child (or the adult) types the code on the child's device, in the installed app where there
  is one (07 §1); input is case-insensitive, strips spaces and dashes, and reads `O` as `0` and
  `I`, `L` as `1`.
- **Redeeming** (`POST /api/v1/auth/pair`, public): one atomic batch inserts the child's session
  from the code's row only while the code is live and its child is **eligible**, deletes the code
  only once that session exists, and then does the rest below (the handover, the eviction,
  `child_paired`), so no sign-out can fall between taking the code and creating the session
  (alpha A34 review P-1). Eligible means the
  child isn't suspended or being deleted and isn't paused (§9.5: its adult onboarded and not
  re-prompted, adult-confirmed for the current `ADULT_AGE`, not suspended or being deleted); the
  same rule decides whether a child can be picked (§9.6). The child session is created exactly
  as §4's (a 256-bit token, its SHA-256 stored, the `__Host-sid` cookie), with its own lifetime:
  valid for **30 days since last use** and **180 days** at most (cookie `Max-Age` 15552000), then a
  new code. The answer carries `needsOnboarding` like a sign-in's (false here, since a paused child
  can't redeem), so the app handles both alike. A child holds at most 3 live sessions: a fourth
  evicts the least recently seen in the same batch, a complete revocation as §4's (its sockets
  closed, its push subscription deleted). Any other answer (wrong, expired, used, a child deleted
  meanwhile or not eligible) is the same `400 INVALID_CODE`, with the same work: the same batch
  runs for every well-formed code, and a malformed one is `400 BAD_REQUEST`.
- **Telling the adult.** Each redemption emails the managing adult "A device was signed in to a
  profile in your household. If this wasn't you, open Settings › Household and sign it out." No
  child's name; counted under its own instance-wide day cap (the household notice cap, 08 §4.2,
  which nothing but these notices can fill) and skipped over it, since it only informs. When
  the redemption ends a session of a different child profile (a device moved from one child to
  another, or another adult's code typed on a child's device), that child's managing adult is
  emailed too, on the same terms: "A device that was signed in to a profile in your household has
  been signed in to another profile." (08 T39). Each redemption sends at most one notice per
  adult: when both profiles are the same adult's, that adult gets one combined notice instead, "A
  device that was signed in to a profile in your household has been signed in to another profile
  in your household. If this wasn't you, open Settings › Household and sign it out." (alpha A34
  review P-5).
- **Guessing odds.** Redemptions are limited per IP bucket (10 / h, `LIMIT_PAIR_IP_HOUR`, with the
  IPv6 layering of 08 §4.1; every well-formed code counts, before the lookup) and failures instance-wide alert at 100 / h
  (`LIMIT_PAIR_FAIL_GLOBAL_HOUR`). Each guess succeeds with probability (live codes) × 2⁻⁵⁰, and
  there are never more live codes than child profiles (one each). With 1,000 child profiles all
  holding a live code at once, an upper bound, each guess succeeds with probability below 2⁻⁴⁰,
  and a million guesses a day for a year stay below one chance in a thousand, and are loud.
- **A device that already has a session** (a shared phone, the adult's own included): redeeming
  deletes that session in the same batch, whoever it belongs to, and the cookie is replaced; the web
  app clears client state first (§4). So handing a phone to a child signs the adult out of it, and
  getting back needs the adult's own sign-in code: a child on a shared device can never reach the
  adult's account through the app. If the adult's mailbox is open on the same device, a child who
  knows how could sign in as the adult with an emailed code; that is outside what the app controls,
  and the pairing screen says so (08 T36): both `/pair` and **Use this device** say "If your email
  is open on this device, sign out of it too: anyone who can read it could sign in as you." before
  the device changes hands (07 §1).
- **Origin and CSRF**: the route is public but state-changing, so the Origin rule (05 §Conventions)
  applies to it as to every cookie-carrying write, and a request carrying a bearer token is
  refused.
- **The child signs out** with the normal sign-out, which says first "You'll need <adult> to sign
  you in again." The child has no sign-out everywhere; the adult has that (§9.9).
- Each redemption writes the `child_paired` event (04 `auth_events`, the child's id and the IP
  hash).

### 9.5 What a child session can do

- Deny by default (MUST): the route table (05 §Token scopes) has a **Child** column; a route a
  child session may not call answers `403 CHILD_NOT_ALLOWED`, and a route with no entry denies
  children like everyone. The route-enumeration test walks every route with a child session.
- A child session may: read its own account (`GET /api/v1/me`), the catalog and its games
  (list, envelope, history, preview); act in its games (moves, resign, decline, seen, accept,
  leave); create games and rematches with the people §9.6 allows, start, cancel and remove seats
  in them, and read `GET /api/v1/players/household` and `/players/recent`; block (`GET` and
  `POST /api/v1/blocks`); change its theme (`PATCH /api/v1/me` with `settings.theme` only); add a
  push subscription while its `notifications` setting is on, and remove one at any time; sign out;
  and open the WebSocket.
- It may never reach (MUST): settings beyond its theme, its display name, other profiles, the
  household routes, account deletion or the under-age exit, sessions, sign-out everywhere,
  API tokens, AI accounts, step-up codes, admin routes, unblocking, join links (lookup, join,
  create), `add-player`, word-list uploads, or feedback (§9.10). It never holds an API token, and
  no token acts as a child.
- **Paused children.** A child's onboarding state is derived from its managing adult, as an AI
  account's is (§8): while the adult isn't onboarded (or is re-prompted, §5), isn't
  adult-confirmed for the current `ADULT_AGE` (§9.2), or is suspended or being deleted, the child's
  `needsOnboarding` is true and the gated endpoints (§5) answer `403 ONBOARDING_REQUIRED`; its
  games carry on through the open ones, and the app tells the child "Ask <adult> to open
  <APP_NAME>." A suspended adult's children are suspended with them, and a deleted adult's are
  deleted first (§9.11).

### 9.6 Who a child plays with: households and links

A child meets only people their managing adult allowed (MUST). For a child `c` with managing adult
`a`, and another human account `y` (never an AI account), **allowed(c, y)** holds exactly when:

1. `y` is `a`; or
2. `y` is a child profile of `a` (a sibling); or
3. a household link joins `a` with `y`'s household adult `b` (`y` itself for an adult, `y`'s
   managing adult for a child), `a` lets `c` play through that link, and, if `y` is a child, `b`
   lets `y` play through it too;

and, in every case, no block in either direction lies between any of `c` and `a` and any of `y`
and (if `y` is a child) `y`'s managing adult. So a block by or of the managing adult applies to
their children, as an owner's blocks apply to their AI accounts (§8). Two children in two
households play together only when both adults linked the households and each let their own child
play through that link. A new link lets no child through and a new child goes through no link:
"only my household" is no child on any link, which is where every child starts (LEGAL, Q20f; the
strictest setting is the recommended default, and whatever Q20f decides, letting a child through a
link stays an **adult** action with the step-up, T34).

**Who can be picked.** allowed() says who may share a game; someone is picked only while they
could be picked at all: an adult onboarded, not suspended or being deleted (as §6.1's past
opponents); a child eligible as in §9.4 (not suspended, being deleted or paused). Anyone else is
`400 INVALID_INVITEES` and isn't listed by `GET /api/v1/players/household`.

**Household links.**

- An adult sends a request (`POST /api/v1/household/links`, **adult**) to another person, picked
  from their own past opponents (`userId`) or by typed address. Either adult may send it; the
  other approves (`…/approve`, **adult**, after confirming their own adult age if they haven't) or
  declines. Approving writes one link, symmetric; either adult removes it at any time
  (`DELETE /api/v1/household/links/:userId`, no step-up). An adult with no children (an uncle) can
  hold links: they let the other household's children play with them, where that household lets
  them through.
- **Letting a child play through a link.** Each adult chooses, per link, which of their own
  children may play through it (04 `household_link_children`;
  `PATCH /api/v1/household/links/:userId { childIds }`). Adding a child is **adult** (with that
  child's current consent and the household step-up); taking one off needs neither and has
  §9.7 rule 5's lobby effects at once. A request that passes no **adult** gate only ever deletes
  rows (those not in `childIds`), never inserts one, so a stale request can't put back a child
  just taken off; under the gate, each added row is inserted by one statement guarded on the link
  row still existing (`INSERT … SELECT … WHERE EXISTS`), so an add racing an unlink or a block
  leaves nothing behind. So a second parent who is linked reaches exactly the children the
  managing adult put on that link, and no other link changes (08 T39). The rows go with the link,
  and approving a link first deletes any rows left for the pair, so a new link lets no child
  through.
- **A typed address never reveals whether it has an account** (Q3), exactly as §6.1: the same
  `202 {}`, reads and writes for every valid address; the request is stored with the address's
  `emailId` and, only for the requester's display, the typed address until the request ends
  (as `invite_email`, §6.5); no email is ever sent for it (the requester tells the person). An
  onboarded human's address gets the request at once; any other address's request waits and is
  claimed when someone completes onboarding with that address, or by the sweep's claim pass, as
  §6.4: a row-level update invisible to the requester. A claim sets the target and makes the
  request `inert` when a block now lies between the two, or the requester already has another live
  request to that person or a link with them. The requester's own address or id is
  `400 BAD_REQUEST` (as `CANNOT_PLAY_SELF`).
- **A request is what was typed or picked**, never whom an address resolves to: it is keyed by
  the requester and the typed address's `emailId`, or the requester and the picked `userId` (04).
  A typed address and a pick that reach the same person are two requests, and a typed address that
  resolves to someone who already has a live request from the requester, or a link with them, gets
  its own row, `inert`, as §6.1's "already added" seat; likewise a pick of someone to whom a live
  typed request from the requester already resolved gets its own row, `inert`, so the target sees
  one request and the requester sees two "Waiting" entries either way. Both are counted toward the
  target's inbound cap, as sent. Only a literal repeat (the same address, or the same `userId`) of
  a live request changes nothing and answers the same `202`; so does picking an adult already
  linked, who may be picked by `userId` for that reason alone (the requester can see the link).
  Sending deletes an expired request with the same key in the same batch.
- **Delivery**: a request is `inert` (never shown, never approvable, expiring like the rest) when
  its pair has a block in either direction, when it is over the target's inbound cap, or as above.
  The inbound cap is 3 per 30 days from all requesters (`LIMIT_HOUSEHOLD_REQUESTS_TARGET_30D`),
  counted at sending by the target address's `emailId` (a typed address's whatever it resolves to,
  a picked past opponent's by their own) in `rate_limits`, so withdrawing gives nothing back; a
  request across a block isn't counted, so a blocked person can't use up the cap. A block made
  later makes every live request between the two `inert`, in the block's batch.
- **The requester sees every request alike**: "Waiting" with the address they typed (or the past
  opponent's name), until it is approved (it becomes a link with the person's display name) or its
  **14 days** pass (it goes). A **decline is silent**: it makes the request `inert` and keeps it
  until it expires, so it goes on showing "Waiting", still counts toward the requester's live
  requests, a withdrawal still answers `204`, and a repeat is still a literal repeat. The target's
  account deletion does the same to requests addressed to them (§9.11). Only a withdrawal, the
  requester's own account deletion, an approval (of that request) and expiry (the sweep) remove a
  request. Sending is limited to 5 a day (`LIMIT_HOUSEHOLD_REQUESTS_USER_DAY`) and 20 live
  (`LIMIT_HOUSEHOLD_REQUESTS_LIVE`) per requester; the count and the insert are one guarded
  statement.
- **What the target sees**: "<Display Name> (<their email>) would like your households to play
  together." with **Approve**, **Decline** and **Block**, in the game list's *Requests* (07 §1),
  with an in-app badge; no push and no email. The requester's address is shown so the target
  recognises them (display names aren't unique); the request screen says so before sending, as the
  invite flow does (07 §1.1). No child's name appears in a request: the target learns which
  children are involved only once the other adult lets them through the link, from
  `GET /api/v1/players/household`. The approval screen says "Only approve people you know in real
  life. Then each of you chooses which of your children may play with the other household."
- **Approving** needs both adults still adult-confirmed and no block between them: the link is
  written in one statement guarded on no block in either direction (after deleting any
  `household_link_children` rows left for the pair), and anything else is the same `404` as an
  unknown id. The approved request goes, and so do the approver's own live requests to
  the requester (the approver has just seen their address); the requester's other live requests to
  the approver become `inert` and show as before until they expire. Approval lets no child through
  (above), and reveals the target's account to the requester: a residual that needs the target to
  act, like §6's.
- A block between two linked adults deletes their link and its children rows, in the block's
  batch, like the past-opponent pair (§6.10), with §9.7 rule 5's lobby effects.

**Picking.** `GET /api/v1/players/household` lists, for the viewer, the people they may pick by
these rules that past opponents don't already cover, each one who can be picked: for an adult,
their own children, the children of linked households let through to the viewer's link, and the
linked adults (pickable without being past opponents only in a game with a child, §9.7 rule 1);
for a child, every `y` with allowed(child, `y`). Each entry has `userId`, `displayName` and, for a
child, the managing adult's display name (`adultName`), so "Leo (Sam's)" can be told apart.

### 9.7 Games with a child

A game **with a child** is one in which any `game_players` row belongs to a child profile, from
creation on. These rules hold whatever the setting (§9.1). Rules (MUST unless stated):

1. **Who can be in it.** At creation (and so at a rematch), with `k` ranging over every child
   among the creator and the picked invitees and `h` over every other human among them,
   allowed(`k`, `h`) must hold for every pair. Every adult the creator picks must also be the
   creator's past opponent (§6.1), linked with the creator's household (the creator, or a child
   creator's managing adult), or the managing adult of a child in the request: a linked adult can't
   use someone else's child to reach an adult they haven't met, while a household's adult (and its
   children) may bring together adults it linked with, as it vouched for each. Otherwise
   `400 INVALID_INVITEES`, the same answer as any invitee that can't be picked. Children and linked
   adults are picked by this rule, not as past opponents; a request without a child is judged
   exactly as before. **Order** (three steps, so a refused request answers nothing about the
   invitees' links with each other):
   1. each pick is one the creator may pick: someone who can be picked at all (§9.6), allowed with
      the creator where either is a child, and for an adult pick the rule above; otherwise
      `400 INVALID_INVITEES`;
   2. then a token request picking a child is `403 NOT_ALLOWED`, and rule 2's refusals are
      `400 CHILD_RESTRICTED`;
   3. only then allowed() among the invitees themselves (pairs without the creator); otherwise
      `400 INVALID_INVITEES`.

   So no one who isn't allowed with a child learns from step 2 that it is one, and the answer
   about two invitees comes only with a request that is otherwise valid and, if it passes,
   creates the game and sends its invitations.
2. **Only picks.** A game with a child is of a game type that can seat a child (its manifest declares `freeText: false` and the instance config marks it `childProfiles: true`, 02 §7.2), and has no typed address, no join link, no AI seat and
   `aiAssistance = off`: each is refused at creation with `400 CHILD_RESTRICTED`
   (`detail: "gameType" | "emailInvitees" | "joinLink" | "agents" | "aiAssistance"`, the first that
   applies in that order; the creator chose each, so naming it reveals nothing), and
   `POST …/join-link` on its lobby is `403 NOT_ALLOWED`. It uses no uploaded resource: an upload in
   its options is refused exactly as someone else's upload is (02 §2.1 rule 7). It is created
   through a session only: a token request picking a child is `403 NOT_ALLOWED`. Both answers come
   at rule 1's step 2, after the creator's own picks are checked, so neither tells anyone holding
   a user id whether it is a child's.
3. **Always invitations.** Every pick in a game with a child is an invitation, never an auto-join,
   whatever anyone's `whoCanAddMe`; a child's own `whoCanAddMe` is fixed at `nobody`. Invitations
   to a child are never `hidden` and don't count toward the inbound cap (§6.7): every inviter is
   already allowed. A rematch with a child, of two players too, is never the auto-join of 05's
   rematch: everyone carried over is invited and gets the generic invitation push (never
   "<creator> wants a rematch.", 03 §7), and it starts once all have accepted. A child creator's
   game starts when every invitation is accepted, or at its Start, as any game.
4. **Accept and Start re-check** allowed() between the accepter and every joined member, and among
   all joined members at Start, alongside the block checks (02 §4 step 1, 05 `…/accept`): a pair
   no longer allowed is handled exactly as a block between them — the accept is written as the
   accepter's Decline and answers `404`; an outstanding effect is written as its own transition and
   the Start or accept answers `409 STALE_GAME`. The accept's and the Start's write carries the
   **household guard** (03 §5.2) beside the block guard (alpha A23): a link, a child taken off a
   link or a block committed first makes it `409 STALE_GAME`, and the next try re-checks.
5. **A pair that stops being allowed** (a link removed, a child taken off a link, a block) has, at
   once and in the same call, the lobby effects of a block between the two (§6.10), with the child
   as the blocker: in each `lobby` they share, the child's seat is declined, or, where the child
   created it, the other's seat is removed. When both are children, the one who created the lobby
   counts as the blocker; when neither did, the later of the two in joining order is declined, as
   02 §4 step 1 orders a block (the later `joined_at`, a row never joined counting as later than any
   joined one), and between two rows equal there (both never joined, or joined at the same time)
   the one with the greater `user_id`. (Seat indexes don't exist yet in a lobby, 04.) At
   most the per-runtime number of lobbies per call, the rest at their next Start or accept
   (rule 4). Every row of a game with a child was picked by `userId`, so every row can be
   attributed and no lobby is skipped for Q3's sake. Games already `active` carry on, as after a
   block; the managing adult can take the child out of one (§9.9).
6. **No past opponents.** A child never forms `past_opponents` rows, in either direction, and
   `canAddPlayers` never lists one: who a child may play with comes from §9.6 alone, so removing a
   link always ends it. `GET /api/v1/players/recent` is empty for a child.
7. **What others see.** A child's row shows its display name and `kind: "human"` to everyone else:
   no child marker in any envelope, summary, history, push or join page (LEGAL, Q20i; recommended
   default: no marker, because allow-listing already limits the opponents to people the adult
   chose, and a marker would single the child out). The child's own `GET /api/v1/me` says
   `kind: "child"`.
8. **No free text to or from a child (MUST), except display names.** A child sets no text another
   person reads: the adult picks the display name; there is no chat, no feedback (§9.10), no
   uploaded word list; and a child plays only game types that can seat a child, whose
   `freeText: false` declaration `pnpm games:verify` checks where it can (02 §7.2), so what a child plays is the game's own
   vocabulary (in the word game, dictionary words, filtered by the removals list, words §9). The
   one free text that reaches a child is the display names of the people its adult allowed,
   checked by §5.1. Child profiles get **no messaging of any kind**; the quick-messages idea
   (10 §Later), if it is ever built, is the only form a child could use, and only under the
   conditions recorded there. Adding chat, free text, public profiles, leaderboards, analytics or
   child self-sign-up to anything a child can reach reopens the legal review (Q20).

### 9.8 What the child is told

- At pairing and, persistently, on the child's game list, lobby and game menu (07 §1), a short
  notice (LEGAL, Q20j; recommended default wording, under 40 words, for a reading age of about 7):
  "<adult> set this up for you. They can see which games you play and who you play with. You can
  only play with people <adult> picked. If something feels wrong, tell <adult>." `<adult>` is the
  managing adult's display name (`adultName` in the child's `GET /api/v1/me`).
- No nudges (MUST): a child's device gets no notification offer, no turn reminder (07 §4), no
  streaks or "someone is waiting" prompts, and nothing that suggests loosening a setting.

### 9.9 The adult's view

What the managing adult sees and does in Settings › Household (07 §1), all session only:

- each child's name, whether its consent needs renewing (§9.2), its `notifications` setting, with
  rename, the settings and delete;
- **devices**: the child's live sessions (user agent, shown as a short label such as "Safari on
  iPhone", 07 §1; signed in; last seen), each with **Sign out**, and **Sign out everywhere**
  (`DELETE …/devices`, which also deletes the child's live pairing code, so a code someone may
  have seen stops working; alpha A34 review S-3); a new pairing code. The adult's own
  sign-out everywhere (`POST /api/v1/auth/logout-all`) also offers "Also sign out your children's
  devices", checked by default;
- **games**: the child's games as the game list would list them (lobby, active, finished from the
  last 90 days, ended from the last 7), with status, end reason, the players exactly as the
  child's own envelope shows them (05 §Common types' rule for rows never joined, judged for the
  child, with each `userId` the child's envelope has) and the **public** summary
  (`summary(state, null)`, 02 §2) — never the child's `view`, seat summary or `final_views` entry
  (04 invariant 4) — and **Take <child> out of this game**
  (`POST /api/v1/household/children/:id/games/:gameId/leave`), which is the child's own Decline,
  Leave or Resign, whichever applies, or Cancel for a lobby the child created, as a transition by
  the child;
- **blocks**: the child's blocks with Unblock (**adult**, §9.2), and Block for anyone the child
  could block (05 §Blocks, judged for the child; the games list gives their `userId`);
- **links**: the adult's household links, each with the children let through it, sent requests
  ("Waiting") and received ones.

This is a view of what the database holds now, not a log: nothing new is recorded about the child
to build it (LEGAL, Q20k; recommended default: no separate activity log).

**What the adult can learn of a game.** The household routes never serve more than the public
summary of a child's game. That is not a guarantee that the adult learns nothing hidden: the adult
can make a pairing code, sign a device in as the child and see what the child sees, the child's own
hidden information included, and act for the child. In a game where the adult, or someone they
are with, holds another seat, that lets them read their child's hand. This is accepted
(docs/security/findings.md F-28, 08 T40): a parent can always look over their child's shoulder,
every such device is listed in the adult's view, and each pairing is announced by email while the
household notice cap allows (§9.4).

### 9.10 Notifications, email and feedback

- **Push**: off for a child until the managing adult turns `notifications` on; then the child's
  device may subscribe from the child's Settings (a user gesture on that device), and gets "your
  turn", "game over" and the generic invitation push like anyone (03 §7). Turned off, the child's
  subscriptions are deleted and `POST /api/v1/push/subscriptions` answers `403 CHILD_NOT_ALLOWED`.
  The auto-join push never reaches a child (§9.7 rule 3), and no push reaches a child while
  `CHILD_PROFILES` is off (§9.1).
- **Email**: never to a child (there is no address) and never naming a child. In a game with a
  child, the turn-nudge and invitation emails to its other players name no player and carry no
  `describe` text (03 §7, §6.2); the emails of this section (the three step-up codes, the
  redemption and deletion notices, counted under the household notice cap, and the
  inactive-profile warning if it is built) name no child.
  No email is sent about a household link request (the requester tells the person).
- **Feedback**: a child can't send feedback (`403 CHILD_NOT_ALLOWED`; Q20 records why): it is free
  text from a child to a person outside the household (the operator), it would keep a child's own
  words with no adult in the loop, and the managing adult can report a problem from their own
  account. The child's app has no feedback link and no **Report a problem**.

### 9.11 Suspension, deletion, sweeps and audit

- **Suspension**: a child is treated as suspended while its managing adult is (derived, like the
  pause; nothing is written on the child's row), and suspending the adult deletes their children's
  sessions and live pairing codes in the same batch (a complete revocation, §4). Unsuspending the
  adult lifts it. An admin may also suspend one child profile by id (its own `suspended_at`), which
  stays until lifted by id, whatever happens to the adult. Both come with the admin suspend and
  unsuspend routes (05 §Admin API, M3); until those exist nothing suspends an account.
- **Deletion**: deleting a child profile runs 04 §Account deletion for it, game steps included
  (resign, cancel, leave: built for child profiles in A33, 10), with no step-up; deleting an adult
  deletes their children first, as with AI accounts (04 step 1). The child's seats in shared games
  show "Deleted player" to the others, whose history stays intact; its sessions, push
  subscriptions, blocks, pairing code, link rows and settings go (LEGAL, Q20l; this is the
  recommended default). Household links and requests sent go with either adult; requests addressed
  to a deleted adult become `inert` and stay until they expire (§9.6).
- **Inactive profiles** (LEGAL, Q20l; recommended default): a child profile with no session used
  for 12 months is deleted by the sweep, after a warning shown to the managing adult in Settings
  and emailed 30 days before (an email counted under the OTP caps, 08 §4.2, naming no child). Not
  built until the legal review decides it (10, A37); until then nothing deletes an unused profile
  and the privacy page doesn't say it does.
- **Sweeps** (03 §8): expired pairing codes and household requests are deleted, and household
  requests waiting for an address are claimed (§9.6); expired child sessions go as any session.
  The 7-day deletion of un-onboarded accounts never applies to a child (it is created onboarded).
- **Audit events** (04 `auth_events`, 90 days like the rest; LEGAL, Q20l), with the adult's id
  unless stated: `child_created`, `child_deleted`, `child_pairing_code_created`,
  `child_link_access_changed` (a child let through or taken off a link), `household_unblock` (an
  unblock for a child, or an adult's own while they manage a child), `household_link_changed`
  (a link written or removed), `child_device_signed_out` (one per call, Sign out everywhere and
  the sign-out-everywhere option included); `child_paired` with the child's id and IP hash. No
  event carries a name.
- **Access to the data**: the screens of §9.9 show everything kept about a child that a person can
  read; anything else is asked of the operator through `OPERATOR_CONTACT`, as for any account
  (LEGAL, Q20m; recommended default: no download export in this milestone).
