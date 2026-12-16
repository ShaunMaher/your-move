# Open questions

Decisions the owner needs to make. Each has a recommended default the coding agent will use if
unanswered by the time it's needed (milestone in brackets).

| # | Question | Recommended default | Needed by |
|---|---|---|---|
| Q1 | ~~Copyright holder~~ — resolved (2026-11-23): "The Your Move contributors"; contributors keep copyright and license contributions under BSD-2-Clause (`CONTRIBUTING.md`). Owner to check their employment agreement covers personal side projects. | — | — |
| Q2 | ~~Email provider~~ — resolved for the proof of concept (2026-11-23, revised in v0.8): the `gmail` provider (Gmail API) on both runtimes, sending from a dedicated user in the owner's Google Workspace domain with an Internal OAuth client and a `gmail.send`-only refresh token — no domain-wide delegation, no app password (09 §2). Gmail's *Sent*-folder copies are an accepted residual with mitigations (08 §5). Move to a dedicated transactional provider (Resend/Postmark/SES) before the instance grows beyond friends and family. Verify SPF/DKIM/DMARC before go-live. | — | — |
| Q3 | ~~"Isn't playing yet" UX~~ — resolved (2026-11-23): never reveal whether an email has an account. Adding by email always gets the same response, work and timing; unknown addresses are invited by email silently (subject to caps); typed addresses are shown back for confirmation before Create; the lobby shows email seats as the typed address to the creator only; adding by email never auto-joins (06 §6.1). | — | — |
| Q4 | ~~Base numbers~~ — resolved: both styles ship as selectable rulesets (words §8.3). | — | — |
| Q5 | ~~First player~~ — resolved (2026-11-23): default `seatOrder: join` (creator first); `random` offered in the new-game flow (02 §4). | — | — |
| Q6 | ~~Deployment target~~ — resolved for the proof of concept (2026-11-23): local Docker deployment published through a Cloudflare Tunnel (`cloudflared`) on a hostname under the owner's domain (09 §4, `TRUST_PROXY=cloudflare`). The Cloudflare Workers target stays in scope and tested in CI. | — | — |
| Q7 | ~~Slur removals~~ — resolved (2026-11-23): yes, ship `removals.txt` starting from a small reviewed list (words §9). | — | — |
| Q8 | ~~Spelling~~ — resolved for v1 (2026-11-23): ENABLE only. **Later candidate:** an Australian/British English list generated from SCOWL/ESDB (the source of Firefox's and LibreOffice's en-AU spell-check dictionaries; github.com/en-wl/wordlist). Its licence is permissive (HPND-style: keep the copyright and permission notices, plus the Benjamin Titze notice for AU data; lists above size 80 add the UKACD notice) and compatible with BSD-2-Clause. A speller list isn't a game list: it needs filtering (lower-case a–z only, no proper nouns, abbreviations or possessives) and lacks many short obscure words players expect, so it would ship as its own dictionary or as `additions.txt` to ENABLE rather than replace it. | — | later |
| Q9 | ~~GitLab~~ — resolved (2026-11-23): the owner's self-hosted GitLab. CI uses that instance's runners and container registry; confirm runner executor (Docker) and registry availability before M0 CI. | — | M0 |
| Q10 | ~~Inviter's email in invites~~ — resolved (2026-11-23): show both display name and email address (06 §6). | — | — |
| Q11 | Turn timeout: now chosen by the creator per game, 1–30 days (02 §4). Are the module defaults right (words 14 days, paths 3 days) and the reminders (at 50 %, plus 24 h before the deadline for timeouts of 3 days or more)? | As listed | M3 |
| Q12 | ~~App name~~ — resolved (2026-11-23): the project is **Your Move** (slug `your-move` for the repo, image and similar identifiers); `APP_NAME` defaults to "Your Move" and stays configurable. | — | — |
| Q13 | ~~OTP length~~ — resolved (2026-11-23): **8 digits** (06 §3). | — | — |
| Q14 | ~~Instance-wide email caps~~ — resolved (2026-11-23): as listed in 08 §4 (200 OTP/h, 1,000 OTP/day, 100 invites/day). Resized (2026-11-28, Claude as owner, issue #18): each day cap lets out up to twice its figure in any 24 hours, so the caps are sized on that worst case against the sender's quota: 500 OTP/day, 100 invites/day, 150 nudges/day, at most 1,500 in any 24 hours against `gmail`'s 2,000, with a startup check against `EMAIL_DAILY_QUOTA` (08 §4.2). | — | — |
| Q15 | ~~Premium layouts~~ — resolved for the proof of concept (2026-11-23): our own original arrangements with the same counts and feel. Getting them checked for legal risk, and refining or replacing them, is tracked as a GitLab issue. | — | — |
| Q16 | ~~Ruleset display names~~ — resolved (2026-11-23): "Classic" and "Casual" ("Purist" considered). | — | — |
| Q17 | ~~`casual` details~~ — resolved (2026-11-23): go with the best guesses, `returnThenDraw`, swap minimum bag 7, 6 scoreless turns (words §8.3). Adjust later if play shows they're wrong. | — | — |
| Q18 | Who may upload word lists: every signed-in player, or only accounts the operator allows? Open uploads are simplest for a friends-only instance; an allow-list reduces copyright exposure if the instance ever opens up. | Every player whose account is ≥ 7 days old or has finished a game, with `DICTIONARY_UPLOADS=false` as the off switch | M6 |
| Q19 | NASPA membership (to license NWL as an operator dictionary for your instance). **Open — owner deciding; no default action.** | — (open) | M6 |
| Q20 | Children. **Decided (2026-11-23):** before the path game ships (M4), a configurable `MIN_AGE` (default 13) is confirmed at onboarding; the privacy page says children play through a parent's account; the name screen warns against full names; copy doesn't market to children; `whoCanAddMe` defaults to past opponents. **(b) specified (2026-12-02, alpha A30, Claude as owner):** adult-managed child profiles with no email, signed in on a device with a code the adult makes, behind `CHILD_PROFILES` (off by default), in 06 §9; design decisions and the **legal points still open** are listed below the table. | The LEGAL items below keep their recommended defaults until the owner's legal representative settles them; `CHILD_PROFILES` stays off until then (10, A37–A38) | A37 |
| Q21 | Name and theme for the path game (placeholder "Paths"). Theme ideas: lanterns on a night river, hiking trails, space lanes. | "Paths", neutral SVG style | M5 |
| Q22 | Simplification made in v0.5: in a word game started by **email invite**, the creator can no longer play their opening move while waiting. The game sits in the lobby until the invitee signs up and accepts. (Games against past opponents still start immediately.) OK? | Accept the simplification (alpha A17 ships email invites with it) | M4 |
| Q23 | ~~Invite sign-ups auto-joined?~~ — resolved by Q3 (2026-11-23): a seat added by email is always an invitation the person accepts, claimed when they complete onboarding (06 §6.4). | — | — |
| Q24 | ~~"Anyone can add me"~~ — resolved (2026-11-23): removed; `whoCanAddMe` is `pastOpponents` (default) or `nobody`, because adding by email must never auto-join (Q3). First games with someone new go through an invitation (one Accept tap) or a join link. Invitations send a generic push that names nobody, so a first invitation isn't missed. | — | — |
| Q25 | ~~npm scope~~ — resolved (2026-11-23): the owner claimed the `your-move` organisation on the public npm registry, so only its members can publish under `@your-move` (08 T29). Placeholder packages are unnecessary: an org-owned scope can't be published to by anyone else, and an unknown name there returns "not found" rather than an attacker's package. Real releases stay on the GitLab registry until an outside author asks, so install instructions still name the GitLab registry explicitly (02 §7.4). | — | — |
| Q26 | The `smtp` email provider needs an SMTP library (08 T14). The usual one, nodemailer, is licensed MIT-0, which is more permissive than MIT but isn't on the licence allow-list (11 §6). Add MIT-0 to the allow-list (or record nodemailer in `docs/licences.md`)? **Owner/legal: Shaun decides.** | Add MIT-0 to the allow-list; until then `smtp` sends nothing (10 M2) | M2 acceptance (or M4 with `gmail`) |
| Q27 | ~~Email nudge details~~ — resolved (2026-11-25, Claude as owner, for alpha A6; revisit after play): nudges stay **off by default**; "idle" means the seat has been in `toAct` for 24 h (not "hasn't opened the app"); one email per game per day, not a daily digest across games (simplest, and the alpha plays one game at a time), with the least recently nudged seats first; a nudge is claimed before it is sent, so a provider failure loses that day's nudge rather than risk repeats; an instance-wide cap of 200 nudge emails a day (`LIMIT_NUDGE_EMAILS_PER_DAY`; 150 since issue #18, 08 §4.2) and 10 per recipient (`LIMIT_NUDGE_EMAILS_PER_USER_PER_DAY`), counted only for nudges claimed (08 §4), because opting in needs only an account and every nudge spends the same sender's daily quota that sign-in codes need (alpha A6 review S-1, S2-2). Like every daily limit it is at most the cap per UTC day and up to twice the cap in any 24 hours; the sum over all three instance-wide email caps at that worst case is sized against the sender's quota in 08 §4.2 (issue #18: the arithmetic first written here left out the doubling of the other two caps); one seat per recipient per run, recipients nudged least recently first (review P3-1); a per-run cap per runtime (100 Node, 4 Workers, 09 §3); an `unsubscribed` suppression is about invite emails and doesn't stop nudges, which have their own opt-out, while `bounced` and `complained` do, and turning nudges on changes no suppression (03 §7, review S2-1), except, since alpha A20 review P-3, the holder's own `unsubscribed` row, which it deletes. | — | — |
| Q28 | ~~When to offer push notifications~~ — resolved (2026-11-26, Claude as owner, alpha A8 review round 1): besides after a game is created, the same once-per-device offer follows a successful **accept** of an invitation (still after that tap, never at sign-in), because an invited player may never create a game and would otherwise find notifications only in Settings (03 §7, 07 §4). | — | — |
| Q29 | ~~A block between two past opponents picked together~~ — resolved (2026-11-28, alpha A23, the recommended default, option (e)): whenever a request picks two or more past opponents (`POST /api/v1/games`, and a rematch carrying over two or more), **every** pick is an invitation, whatever its `whoCanAddMe`; a block between two picks makes the later one's invitation `inert`, which the creator sees as invited like the rest, so no pick's state depends on a block (06 §6.1). A single pick may still auto-join; its only block check is with the creator (`INVALID_INVITEES`, as for anyone the creator can't pick). Reasoning: every other option (a) to (d) leaks the block to the creator or seats a blocked pair together, because an auto-join is visible to the creator by design; (e) costs one Accept tap in group games. Its consumption of limits must not differ either (the lesson of alpha A17 review S-1): an `inert` pick counts toward the per-pair limits and live-game cap by (creator, `userId`) exactly as a `normal` one, never toward the inbound cap, and spends only the never-read `silent` invite-email counters, as every unmailed pick does. What the finished game shows the `inert` holder of a rematch invitation: `rematch.you = none`, like any row that gives no access, so it offers no Accept that would fail (05, 06 §6.11); they can still learn of the rematch from the other players (the comparing-answers residual of 08 T24). | — | — |
| Q30 | Invite email details (alpha A17). (a) Its subject names the inviter by display name ("Sam invited you to play Words on <APP_NAME>"), so the person recognises who it is from; the name is the only user-chosen text, limited by the display-name rules (06 §5.1) and encoded by the MIME builder (08 T14), but it is still a 24-character line a stranger chooses that lands in someone's inbox. The alternative is a fixed subject ("You're invited to play Words on <APP_NAME>") with the name only in the body. (b) After onboarding, a new user whose address had seats lands on the game list, where the claimed invitations wait under *Invitations*, rather than being taken straight into one. | (a) the display name in the subject, as 06 §6.3 now says; revisit if invite spam appears. (b) The game list: it is where every invitation lives and needs no special case | M4 |
| Q31 | ~~Pairs history positions~~ — resolved (2026-11-29, Claude as owner, pairs spec review PS-P-5): records name **no** card, only who turned a first or a second card ("Ann turned over a card"). With positions, the history drawer alone shows which two cards were turned together and missed, and late in a game that is enough to work out where a pair lies without remembering any face, which defeats the memory design for every honest player who opens the history. The view still shows the latest miss until the next first card (games/pairs.md §4, §8.5). | — | — |
| Q32 | Name for the memory game (placeholder "Pairs", games/pairs.md). A published card game is already titled *Pairs*, so the name may need a trademark check. The UI, rules text and assets must in any case avoid the lineage names "Memory" and "Concentration" (names that commercial editions and a television show have used). A rename changes only the manifest's `name` (and copy): the `type` id `pairs`, the stored `game_type` and the package name `@your-move/game-pairs` stay, as for paths under Q21. **Owner/legal: Shaun decides**, like Q21. | Keep "Pairs" as the working name in code and spec; settle the shipped name before the client slice is installed | Pairs client slice |

## Q20: child profiles (alpha A30, 2026-12-02)

Design decisions (Claude as owner; spec in 06 §9):

- **The operator setting** `CHILD_PROFILES`, off by default (project-owner decision): with it off,
  nothing changes, so the code can be merged before the legal decisions (06 §9.1). It removes entry
  points only: every rule of a game with a child holds whatever the setting, no push reaches a
  child while it is off, and an adult who manages children keeps a reduced Household to see their
  games, take them out and delete them (review A30-S-1, A30-P-7, A30-P-13).
- **Q20c, scope.** Child profiles under one adult account only. "Household profiles" for adults
  (several adult profiles under one email) are **out**: anyone with the inbox could use every
  profile, and one email being one adult keeps §3's sign-in as it is; a later idea if asked for.
  **One managing adult per child**, no second manager or transfer in this milestone: two managers
  could undo each other's choices about who reaches the child (the ex-partner case, 08 T39); a
  second parent is their own household and reaches the child through a household link.
- **Q20d, sign-in.** An adult-made **pairing code**, typed on the child's device (06 §9.4), as the
  owner leaned. The proposal's one-code-per-profile in the sign-in email is rejected: it breaks
  §3's cap of 3 live challenges or multiplies the guessing odds N-fold against the same budget,
  only one code fits the subject line's autofill, it shows the household's size to anyone with the
  inbox, and it needs the adult's mailbox every time. Deviation from the lean: **no QR code** in
  this milestone, because scanning opens the system browser, which on iOS isn't the home-screen
  app's cookie jar (06 §1). The code is 50 bits, 10 minutes, single use, HMAC'd at rest, never
  emailed; the child's devices are listed and revocable by the adult.
- **Who a child meets.** Household links that both adults approve (with a step-up code), instead
  of the proposal's address and domain allow-lists: a typed address never reveals an account
  (Q3), no domain can open a child to everyone, and the target always consents. **Per link, per
  child**: each adult chooses which of their own children may play through each link (none at
  first), so a second parent can be let in without opening the child to every other linked
  household (review A30-P-14, A30-S-15).
- **A child doesn't bridge adults.** In a game with a child, every adult the creator picks is the
  creator's past opponent, linked with the creator's household, or a picked child's managing adult
  (review A30-P-3): a linked adult can't use someone else's child to reach a third adult, while a
  household may bring together adults it linked with.
- **Step-up.** One verified household code opens a 10-minute window on its session, so setting up
  a family takes two or three codes, not seven (review A30-P-4); the window is a T34 residual.
- **The adult can see their child's hidden information** by pairing a device as the child: an
  accepted residual (F-28; review A30-S-6), since a parent can always look at the child's screen.
- **Game types.** Only game types whose manifest declares `freeText: false`, and which the operator
  marks `childProfiles: true` in the instance config, can seat a child; `games:verify` checks the
  declaration where it can and fails when an upgrade drops it, and running games finish under
  their pinned rules version (review A30-S-7, A30-S2-1); display names are the one free text a
  child reads.
- **Notices.** The adult is emailed (naming no child) when a device is paired to a child and when a
  child profile is deleted; sign out everywhere can include the children's devices (review
  A30-S-9).
- **Known limit**: an older sibling with an account of their own can't play with a younger
  sibling's profile (06 §9; 10 §Later; review A30-P-27).
- **What others see** of a child: its display name only (and Q20i below). **What the child sees**:
  the notice of 06 §9.8 and no nudges. **What the adult sees**: the child's current games (public
  summaries only), devices, blocks and links, and can take the child out of a game (06 §9.9).
- **Feedback**: a child can't send feedback (06 §9.10): it is free text from a child to someone
  outside the household, kept with no adult in the loop; the adult reports problems from their own
  account.
- **No messaging** of any kind for a child; the quick-messages idea (10 §Later) is the only form a
  child could ever use, under its conditions.
- Child profiles never become past opponents, are never auto-joined, never use join links, typed
  addresses, AI seats or AI assistance, and every child-human pair in a game is re-checked at
  accept and Start (06 §9.7).

Decided in alpha A33's review (Claude as owner, 2026-12-02):

- **No block within one household before A35** (review A36-P-4, 2026-12-05). A child may block
  anyone it shares a game with, but a block between a child and its own adult, or two siblings,
  puts the adult between every pair of the household (06 §9.6) and cuts the child off from all of
  it, and only the household blocks routes (alpha A35) can undo a child's blocks. Until they exist,
  `POST /api/v1/blocks` refuses such a block with `403 NOT_ALLOWED` and the lobby offers no Block
  for them. A35 lifts it together with the unblock gates. Recommended over bringing the household
  blocks routes forward (a larger slice, before the live instance's first child plays) or accepting
  the dead end (a tap by a young child that no one could reverse).
- **An account being deleted is unusable, sign-in included** (review A33-P-1, A33-S-1). The spec
  was silent on signing in to an account whose deletion is pending (an adult left marked until
  the sweep deletes their children). It is treated like a suspended account: sign-in verify
  answers the same `400 INVALID_CODE` and writes `otp_failed`, so the answer says nothing about
  the account; a session of a marked account is no session (`401`); and adding a child needs an
  adult who is a human, not suspended and not being deleted, judged in the insert itself (04
  §Account deletion). Why: 04 already says unusable from the moment deletion starts, and anything
  else lets a user who was told "deleted" keep playing, and even add a child the sweep then
  deletes without notice.
- **The onboarded gate refuses a re-prompted account** (review A33-P-5). 05 and 06 §9.2 could be
  read either way; the stricter reading is taken, consistent with every other onboarding-gated
  route (alpha A21): renaming a child, changing its theme or turning its notifications on answers
  `403 ONBOARDING_REQUIRED` both for an account that never finished onboarding and for one
  re-prompted after a `MIN_AGE` rise. Why: a re-prompted adult hasn't confirmed the current
  minimum age, and the rest of the API already treats them as not onboarded.
- **Account deletion's game steps run in bounded steps** (review A33-P-2, A33-P-3). A step is one
  game's departure or one account's finishing batch. Node takes 50 a request and 100 a sweep run;
  the Worker's requests do step 1 only (mark, sign out), and its sweep runs the deletion step in a
  Cron Trigger invocation of its own, 3 steps a run, so it fits the Free plan's D1 limit
  (09 §3). Within a run a game whose step failed or kept losing races is skipped, so one game that
  always fails can't take the run's budget, and an account waiting more than a day raises the
  `account_deletion_stalled` alert once a UTC day (09 §5). Why no persistent rotation: it needs a
  migration for a case the alert already brings to the operator.
- **The household notice cap counts in the email budget whatever the setting** (review A33-P-7,
  A33-S-5): with `CHILD_PROFILES` off a managing adult can still delete a child profile and is
  notified, so *H* is in *W* always (08 §4.2). An instance that lowered the other caps to fit a
  small `EMAIL_DAILY_QUOTA` must lower `LIMIT_HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY` too, or it won't
  start (docs/deploy.md).
- **Renewing consent uses the `household` code**, whose email now names it ("Your code to change
  who your children can play with or renew your consent", review A33-S-4), rather than a purpose
  of its own: a fourth purpose would add a template and a limit for a rare action.
- **No claims about features not built**: the consent and privacy wording say only what A33 builds
  (no "see your child's games" until A36), and the server warns at startup while `CHILD_PROFILES`
  is on with the placeholder consent wording (review A33-S-3).
- **No end-to-end test of Settings › Household in A33** (review A33-P-12): its row asks for
  component tests, which it has; A34's Playwright check (an adult makes a pairing code, 10) is the
  first browser run of the adult's side, and should reach it through Settings › Household.

Decided in alpha A34's review (Claude as owner, 2026-12-05):

- **Redeeming a pairing code is one batch** (review A34-P-1): the child's session is inserted from
  the code's row only while the code is live and the child eligible, and the code is deleted in the
  same batch, so no sign-out can fall between taking the code and creating the session. Why: with
  two steps, an adult pressing Sign out everywhere on reading the notice could miss a thief's
  session being created a moment later.
- **One notice per adult per redemption** (review A34-P-5, A34-S-1): a device moving between two
  children of the same adult sends that adult one combined notice, not two, and 08 §4.2's sizing
  says how far two cooperating adults can go. Why: each extra notice per redemption makes the
  household notice cap, which only these notices fill, cheaper to exhaust.
- **Sign out everywhere for one child also deletes its live pairing code** (review A34-S-3): the
  adult who suspects a code was seen has no other way to cancel it. It only restricts.
- **The `/pair` fallback address is the page's own origin** (review A34-P-10): `GET
  /api/v1/config` has no `PUBLIC_URL`, and a field just for this isn't worth adding; the two are
  the same wherever the app is served from `PUBLIC_URL`.

Decided for the first Workers deployment (Claude as owner, 2026-12-16):

- **Two environments**: beta, deployed from every green `main` after a first deploy by hand, and
  production, deployed by hand from `v*` tags (09 §6). Rolling back is deploying an older tag again, so migrations stay additive.
- **The account stays on the Workers Free plan** (09 §3). A request that may pass a Free limit is
  changed rather than the plan; the candidates are listed there and in 10.
- **App secrets never enter CI**: the operator sets them with the first deploy, and CI's deploys
  keep them (09 §3). Why: every job of the environment would receive them, for something done once.
- **CI may hold the beta's deploy token**, though it reaches the whole Cloudflare account and probably
  every hostname in its zones (findings.md F-29, accepted 2026-12-16). Reviewed before production is
  provisioned on Workers and before any third-party game is installed. An operator who decides
  otherwise deploys by hand, or gives the beta a Cloudflare account of its own.

**LEGAL — pending; for the owner's legal representative.** Each has its recommended default, which
the spec uses until settled (research notes, not legal advice, informed the defaults; the design
aims at the strictest common standard among Australia's Privacy Act and draft Children's Online
Privacy Code, the UK Age Appropriate Design Code, COPPA and GDPR art. 8):

| # | Point | Recommended default |
|---|---|---|
| Q20a | The adult threshold and how adult age and parental status are assured | `ADULT_AGE` 18, self-declared; at each child's creation the adult confirms parental responsibility (or the permission of whoever has it) |
| Q20b | Consent wording, and whether a confirming email to the adult ("email plus") is needed | One explicit screen, not pre-ticked, with the elements of 06 §9.2, its time and text version recorded; a changed wording asked again at the next household action; no confirming email unless advised (it would count under the OTP caps) |
| Q20e | Whether `MIN_AGE`'s meaning changes | Unchanged: the minimum age for an account of one's own; child profiles are for younger children through their adult |
| Q20f | The default of who a child may play with | Only their own household: no child on any link until the adult adds them, link by link (letting a child through a link stays an adult action with the step-up whatever is decided) |
| Q20g | Which jurisdictions the defaults target, and the audience statement | Design to the strictest common standard; state "for friends and family; child profiles are for children whose parent or carer has an account with us"; no geofencing |
| Q20h | Whether any age (or age band) of the child is collected | No |
| Q20i | Whether other players may see that a player is a child | No marker anywhere (`kind: "human"` to others) |
| Q20j | The child notice and the privacy page's children's section | The 06 §9.8 notice at pairing and persistently on the child's screens; a ~150-word "For kids and grown-ups" section plus the full policy, with the parent's rights (to review what is kept, and to delete it, which is also how further collection is refused: there is no separate switch) |
| Q20k | Whether an activity log about the child is kept for the adult | No log: the adult's view reads current data only |
| Q20l | Retention of what is kept about a child | Everything goes with the profile, shared games keeping "Deleted player"; audit events 90 days like all `auth_events`; backups per the operator's stated retention; a profile unused for 12 months deleted after a warning to the adult 30 days before |
| Q20m | Whether a download export of a child's data is needed | No: the adult's screens show it, and anything else goes through the operator contact |

The legal review is reopened by any of: chat or free text, messaging beyond quick messages,
public profiles or leaderboards, analytics or advertising, collecting a child's age, or child
self-sign-up.
