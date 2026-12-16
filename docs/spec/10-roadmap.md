# 10 — Roadmap

Each milestone goes through the agent loop in `CLAUDE.md`: **coder → picky reviewer → security
reviewer → coder fixes → owner sign-off**. A milestone is done only when its acceptance criteria
pass in CI.

## M0 — Skeleton and engineering standards
The project's foundation, built to 11 (engineering standards) from the first commit.
- Toolchain: `mise.toml` (Node 26 LTS, pnpm 12, plus gitleaks, osv-scanner and oasdiff),
  `packageManager`, `engines` (11 §1).
- pnpm monorepo per 03 §3 with every package directory created (empty packages export a
  placeholder and a test; placeholders are knip-ignored with the milestone that fills them, 11 §6),
  `@your-move/*` scope, TypeScript project references and the strict settings (11 §2). Every
  placeholder package, including those that will be published (`sdk`, `testkit`, `api-client`,
  `mcp`, the games), is **`"private": true`** until the milestone that fills it removes the flag,
  so the first `main` pipeline can't publish `0.0.0` placeholders.
- Quality tooling (11 §3–§6): Prettier, ESLint flat config (typescript-eslint strict type-checked,
  React, hooks, jsx-a11y, import rules, eslint-comments), dependency-cruiser architecture rules
  (11 §5, including the game-package ruleset in `packages/testkit`), knip, licence check, gitleaks,
  OSV-Scanner, `.editorconfig`, `.gitattributes`, `CODEOWNERS`, `SECURITY.md`.
- Tests wired (11 §4): Vitest workspace with coverage thresholds, fast-check, Testing Library,
  Playwright (WebKit iPhone + Chromium) with one smoke test, the API contract-test harness running
  against both runtimes.
- Git workflow (11 §7): lefthook hooks, commitlint, Changesets without a bot (no packages published
  yet; `release/<date>` flow documented).
- Renovate configuration (11 §8: no automerge, `:semanticCommits`, `ignoreScripts`) and its
  scheduled job in the `renovate` environment, the only job that receives `RENOVATE_TOKEN`.
- `.gitlab-ci.yml` with every stage in 11 §9 in the order validate → test → build → e2e → security
  → publish → deploy; unprivileged jobs, native per-arch image builds with kaniko (or rootless BuildKit) on the
  `arch-amd64` / `arch-arm64` runners; publish jobs in the `release` environment (protected,
  environment-scoped variables; GitLab CE has no protected environments, 08 §6) using the release
  credentials (failing clearly when they aren't configured; nothing to publish yet).
- `apps/worker` and `apps/node` both serve `packages/server`'s Hono app and the Vite SPA shell.
  The API skeleton is versioned from the start: `GET /api/health` and `GET /api/v1/health`,
  `GET /api/v1/config` (so the shell takes its title from config, 03 §9),
  the OpenAPI document at `/api/v1/openapi.json` (no rendered docs page, 05 §Versioning),
  `@your-move/api-client` generated from it (`openapi-typescript` + `openapi-fetch`) and used by
  the SPA's health check, and the `oasdiff` breaking-change check.
- Instance composition plumbing (02 §7.3): `instance.config.ts` (empty game list); `pnpm
  games:generate` writing the git-ignored `generated/` (server registry, client import map and
  `installed.json`) that `apps/*` inject into `createApp({ platform, games })`, run from the root
  `prepare` script and before typecheck, lint and test (11 §3); `pnpm games:check-db` reading only
  `installed.json`; and the **M0 subset** of `pnpm games:verify`: duplicate or invalid type ids, the
  SDK peer-range check, the licence allow-list with `acceptLicence`, the dependency rules of
  02 §7.1.1 (the SDK, `zod` and `react` as peers only, nothing else as a peer, other
  `dependencies` reachable only from the client), and the import ruleset, each unit-tested
  against fixture packages, plus a `--fast` flag that is accepted and documented. The
  test-kit run, the manifest-vs-engine check, icon sanitisation, the built-output ESLint rules and
  the real fast/full split need the SDK types and kit, so they land in **M1**.
- Config schema with secret redaction + `.env.example`; shared security-header definition applied
  on Node and emitted as `_headers` for Cloudflare.
- Docs: README quick start, CONTRIBUTING (dev setup, commands, conventions, review process), the
  first three ADRs (11 §10), `docs/guides/writing-a-game.md` stub.
- **Accept:** a fresh clone + `mise install` + `pnpm install` + `pnpm dev:node` / `pnpm dev:worker`
  serves the SPA and the health endpoints; stages 1–5 of 11 §9 (the ones that run on MRs) are green
  on an MR; each gate is shown to fail by **fixture tests run in CI** against the real configs (a
  lint error, an architecture-rule breach such as an engine importing `node:fs` or using
  `Math.random`, a coverage drop, a fake `ym_pat_` string, a disallowed licence, a breaking OpenAPI
  change, a commit message not in Conventional Commits form); end-to-end tests run against the
  **Node build output** (`node apps/node/dist`), not the image; the Docker image builds natively for
  amd64 and arm64 without privileged jobs (MR pipelines build but never push); **the image runs**:
  checked on `main` by the post-push smoke job (09 §6), and locally once with `docker build` +
  `docker run` and a `/api/health` request, recorded in the MR; header test passes on both targets;
  Renovate's first run (manual trigger of the scheduled job) opens its Dependency Dashboard; and
  no MR-pipeline job can read `RENOVATE_TOKEN` or the release and production variables (a CI check
  that prints only whether each variable is set, run on an MR).

## M1 — Game SDK + words engine + dictionary
- `@your-move/sdk`: `GameDefinition` / `GameClientModule` / `GameManifest` types, recording
  `RandomSource`, `Resources`; `@your-move/testkit`: the generic test kit (02 §6: schema, replay,
  perturbation secrecy, termination, turn sanity, CPU budget, cross-game isolation; fast and full
  modes) and the game-package built-output rules (02 §7.5: dependency-cruiser ruleset and the
  engine ESLint config). The SDK is **0.x** until M4 (02 §7.4), exports the client-facing API types
  and re-exports zod as `@your-move/sdk/schema`, with React helpers only at `@your-move/sdk/client`;
  the API Extractor report is committed. `pnpm games:verify` gains the rest of its checks (the kit,
  manifest-vs-engine, icon sanitisation, built-output ESLint rules on engine and manifest output,
  fast/full modes). Once real games are composed, the builds close the gap between what
  `games:verify` checks and what bundlers read: after the web, Node and Worker builds, every
  bundler metafile input under an installed game package's directory must be a file
  `games:verify` checked, or the build fails. Publishing to the GitLab package registry happens
  from `main` after merge (11 §7). **Accept (release path):** with GitLab protected packages for
  `@your-move/*` and protected container repositories configured (both exist on our CE version,
  since M0), the release credentials publish from `main` through them (if protected packages refuse
  the deploy token, the F-9 fallback is applied to packages and recorded), and an MR pipeline can
  neither read them nor publish; give the two publish jobs separate environment scopes so each sees
  only its own credential (F-8).
- **The reference game package** `@your-move/game-example` (02 §7.6): exercises everything the
  word game doesn't — 2–4 players, a hidden hand, elimination, and one simultaneous secret phase
  (multi-seat `toAct`). It proves the contract and kit before the word game uses them, drives the
  M3 framework tests, and is the template for third-party authors. `docs/guides/writing-a-game.md`
  written around it.
- **Broken fixture modules** (02 §6) that the kit must reject.
- `words` ruleset schema, registry, behaviour variants (`swapOrder`), and the two MVP rulesets `classic` and
  `casual` (words §8.3) with original, symmetric premium layouts.
- Dictionary registry + build (per-dictionary `meta.json`, checksum, additions/removals, compact
  output, alphabet manifest), `DictionaryProvider`, lookup, and the ruleset↔dictionary compatibility
  check. MVP dictionary: `enable`.
- `words` engine as a `GameDefinition` (games/words.md §10): setup/deal, placement validation, word
  finding, scoring, swap/pass, resign/timeout, end conditions, final scoring, view, preview —
  packaged as `@your-move/game-words` with its manifest (02 §7).
- Releases: `v*` tag pipelines create a GitLab Release that records the image digests and the
  package versions published.
- Release path: Changesets bumps a package **major** when a peer dependency it names is bumped
  out of range, so an SDK minor would take `@your-move/testkit` (peer `@your-move/sdk` `^0.x`) to
  1.0.0 and break "0.x until M4". Settle how the testkit and the SDK are versioned together (e.g. a
  `fixed` group, or `onlyUpdatePeerDependentsWhenOutOfRange` with a peer range spanning `0.x`)
  before the second SDK release; the first (0.1.0, M1a) bumped both together by hand.
- **Accept:** a Maintainer-triggered MR pipeline's `CI_JOB_TOKEN` cannot push to a protected
  container repository or an `@your-move/*` package version (if it can, protection is raised to
  Owner, the release registry token is reissued with the Owner role, and the release credentials
  are confirmed to still publish; F-9);
  the kit fails every broken fixture and passes the reference module at 2, 3 and 4
  players; `pnpm games:verify` passes with `example` and `words` installed and fails when either
  violates an architecture rule; a game package built in a separate scratch repository from
  `pnpm pack` tarballs of the SDK and testkit, following the guide, passes the kit and the
  built-output rules; words engine passes the generic test kit (including the CPU budget on `worstCase`
  inputs) under every ruleset; ≥ 95 % line coverage on
  engines and SDK; table-driven tests for every rule in games/words.md incl. edge
  cases (cross-words only, blanks on premiums, two DW stacking, bingo, extending existing words,
  first move rules, game end variants, both `swapOrder` variants, each MVP ruleset's tile table
  and premium counts); property tests run under **every** ruleset: tile conservation and replay invariants
  over thousands of random legal games played by a simple bot (seeded `RandomSource`). Measured
  dictionary lookup CPU and Worker startup time recorded.

## M2 — Auth
- DB schema + migrations on both drivers; repository interfaces + both adapters + shared repository
  contract tests; `Platform` for both runtimes; HKDF subkeys; `isLocalDev` predicate.
- OTP request/verify, sessions, display-name onboarding (the age confirmation and its rules arrive
  in M4), logout/logout-all, `/me`, rate limiting, email providers (`console` and `smtp`; `gmail`
  arrives in M4, Q2), security headers, Origin checks (cookie requests only; bearer tokens arrive in
  M3).
- Step-up codes for account deletion (06 §7). No admin surface yet beyond `ADMIN_EMAILS` config:
  the Admin API needs admin tokens, which arrive with API tokens in M3.
- Sign-in UI + welcome screen, PWA manifest/icons/service worker basics.
- **Accept:** integration tests for every 06 §3–§4 rule (expiry, attempts, 3-live-challenge behaviour,
  silent per-email drop creates no challenge, enumeration response *and* timing parity, rate limits
  incl. IP bucketing/XFF parsing, global caps); 50-parallel-verify race test on both drivers;
  logout-all test; Origin/JSON enforcement tests; `/__dev/emails` 404 in production config;
  zero CSP violations in Playwright; verified on a real iPhone home-screen install that sign-in
  persists across app restarts and that the home-screen label uses the runtime `APP_NAME`.
- **Deferred from M2b (the server half, review round 1), each with its target:**
  - `smtp`: pending **Q26** (the library's MIT-0 licence is an owner/legal decision). Until a
    sending provider exists (`gmail` in M4, or `smtp` once Q26 is decided) only `console` sends,
    so **M2 can't be accepted** — the real-device sign-in check needs real email — before then.
  - `GET /api/v1/me/sessions` and `DELETE /api/v1/me/sessions/:id`: M2c (with the sign-in UI).
  - `settings` in `PATCH /api/v1/me` (`emailNudges`, `whoCanAddMe`, `theme`): `emailNudges` in
    alpha A6, default off (03 §7); `theme` in alpha A9; `whoCanAddMe` in M4.
  - Turnstile: not built; configuring `TURNSTILE_*` refuses to start until it is (M4). The global
    caps alert instead (F-12).
  - Account deletion's game steps, `deletion_requested_at` and nulling `admin_audit.target_id`
    (04 §Account deletion): M3, with games and the Admin API.

## Alpha — the first playable release (a cut across M2–M4)

The first thing a real person plays: two people who each sign in with an emailed code play a full
words game against each other, on phones, on the proof-of-concept deployment (09 §4). The alpha is
built **before** the rest of M3 and M4, from these slices; each is a branch with its own review,
and slices without a dependency on each other are built in parallel.

| Slice | From | Contents | Depends on |
|---|---|---|---|
| A1 — sign-in UI | M2 | Sign-in screens (email → code), display-name onboarding, welcome screen, sign out; PWA manifest, icons and service worker basics | M2b |
| A2 — framework core | M3 | Games registry, the inbound invitation cap (08 T20, 06 §6.7) and lazy expiry of overdue lobbies (since the alpha has no blocks and no sweep), game storage repositories, the lifecycle needed for one game between existing users (create with options, invite an onboarded user per `whoCanAddMe`, accept, decline, start, submit and preview, resign, finish with final views and ranking), `toAct`, the game envelope and history endpoints, catalog/config/rules endpoints, the built-in dictionaries through `DictionaryProvider`, the error table, the OpenAPI document; the M3 transition race tests and route-wide secrecy test for what this slice ships | M2b |
| A3 — words board UI | M3 | The words `GameClientModule` (02 §3): board, rack, tap-to-place and drag, blank picker, live preview, shuffle/recall, swap/pass/resign dialogs, the view-level play analysis; built against the shell contract with component tests, so it doesn't wait for A2 | M1b |
| A4 — shell UI | M3 | Game list, new-game flow (game picker → options → players), lobby, game frame (header, menu with resign — a confirm dialog, then the API's resign call; 02 §3 keeps resign out of the module — history drawer, finished screen), lazy module loading, the public word list's download and cache for the module's previews; the players step says the other person must have signed in first (A2 seats only onboarded users; the onboarding claim of an address's seat was left for M4, and alpha A17 builds it); catalog icons rendered as `<img>` from a `data:` URL, never inline SVG; Playwright two-player words game, including a resignation, on the WebKit iPhone viewport | A1, A2, A3 |
| A5 — deployment | M4 | `gmail` provider and the shared MIME builder (with T14's hostile-name tests), `docker-compose.tunnel.yml` with `*_FILE` secrets and the tunnel acceptance tests, the deploy docs for both | M2b |
| A6 — email nudges | M4 | The optional "It's your turn" email nudge (03 §7): `settings.emailNudges` in `PATCH /api/v1/me` (default off) and its Settings toggle, `users.email_id`, the unsubscribe route with `List-Unsubscribe` and RFC 8058 one-click (05 §Email links, T17), and a `sweep()` with only its "send due email nudges" step, run by a Node `setInterval` and the Worker's Cron Trigger (03 §8); tests for the token, the one-click POST, the 24 h and once-a-day rules, suppression, provider failure and the nudge text (T18) | A2, A5 |
| A7 — install guide | M4 | The `/install` screen (07 §1, §4): "Add to Home Screen" steps for iOS Safari, a note for Android Chrome and an "already installed" state, and the dismissible banner that points iOS Safari visitors to it; component tests and a Playwright check on the WebKit iPhone viewport | A1, A4 |
| A8 — turn notifications | M4 | Web Push for "your turn" and "game over" (03 §7, 02 §8): RFC 8291 encryption and RFC 8292 VAPID on WebCrypto in `packages/server`, sent in the background after the transition and never to its actor; `push_subscriptions` with its 10-per-user cap and session cascade (04), the two `/api/v1/push/subscriptions` endpoints (05) with T12's endpoint allow-list and key checks, removal on `404`/`410`, `pnpm gen:vapid` and the VAPID secrets in the tunnel compose file (09 §1); in the web app the service worker's `push` and `notificationclick` handlers, the Settings toggle with its iOS Safari explanation, the once-per-device offer after a game is created, the launch re-save and the sign-out unsubscribe (07 §4). Tests: RFC 8291's example, the VAPID token, T12's allow-list table, the cap, cascade and clean-up on both adapters, who is pushed to, payloads decrypted as a device would with no hidden state (T18), and the worker's handlers; checked by hand on an iPhone with the app on the Home Screen of the proof-of-concept deployment | A2, A4, A7 |
| A9 — theme choice | M4 | The manual light/dark override of 07 §5: `settings.theme` (`"system"`, `"light"` or `"dark"`, default `"system"`) in `PATCH /api/v1/me` (04, 05), the Settings "Appearance" choice, `data-theme` on the page's root element and the per-device `ym.theme` copy that stops a flash on launch (07 §5, 06 §4); tests for the setting on both adapters, the choice and its storage failures, and a Chromium accessibility check of the dark theme | A1, A4 |
| A10 — clearer turns | M3 | The words board's turn chip, filled acting seat and off-turn planned tiles (07 §2): the local score but no word check or request while it isn't your turn, and the plan becomes a placement in place when it is; Board and styles tests (contrast pairs) and a Playwright check that an off-turn tile is marked planned | A3 |
| A12 — past opponents | M3, M4 | Starting the next game with someone you've finished one with, without typing an address or accepting an invitation: `GET /api/v1/players/recent` (05), `{ userId }` invitees in `POST /api/v1/games` checked against `past_opponents` and blocks (`INVALID_INVITEES` otherwise, 06 §6.1), the auto-join of a picked past opponent under the default `whoCanAddMe` (an invitation instead when AI assistance is allowed, 02 §4), the start at creation when every seat is filled that way (05 Created), the per-pair limits by (creator, `userId`) (06 §6.7), the "<creator> added you to a game" push to the added player (06 §6.2, 03 §7), and the new-game players step's "People you've played" (07 §1.1). Tests: the rules above on both adapters (the repository contract and the transition race of a start at creation against the added player's decline), the route-wide secrecy test over a game started at creation, the push recipients and text, and a Playwright rematch: two people finish a game, then one picks the other and both land on the board. Stays at M4: the `whoCanAddMe` setting itself (everyone has the default, `pastOpponents`; a stored `nobody` is honoured), blocking (the `blocks` table is read at creation only, as 06 §6.1 requires there; the block checks on accept, start and join stay M4's, and nothing writes `blocks` until M4), the generic invitation push (since built by alpha A20) and link joiners' "Add <name> to your players?" (join links are M4's) | A2, A4, A8 |
| A13 — drag off the board | M3 | A placed (or planned) tile dragged off the board and released anywhere but a square returns to the rack, with a ghost cue and a status-line announcement (07 §2); gesture and Board tests and a Playwright check that a tile dragged off the board is back on the rack | A10 |
| A14 — no-play hint | M3 | The words board's "No word can be played with your tiles" hint (07 §2, words §10.8): a pure, exhaustive, step-capped search in the engine over the viewer's rack, the board and the game's `public` word list, run in the client in slices once per game version on the player's turn, suggesting a swap when the bag allows one and a pass otherwise, and silent when it can't prove there is no play. The board gets the list through a new optional `resources` prop on `BoardProps` (02 §3): the shell reads the game's public list back from the word-list cache, checks its digest again and hands it over as one object per game (07 §4); previews stay on the server. Tests: rule tables, a brute-force property test on a small board, `validate` on every play found in random games, a benchmark with 0–2 blanks, Board tests for each answer, shell tests that only a public, intact, loaded list is handed over and stays one object, and a Playwright check that a real game shows the hint | A3, A4, A10 |
| A15 — rematch | M3, M4 | A "Rematch" button on the finished screen (07 §1) that starts a game with the same setup and the same people, through `POST /api/v1/games/:id/rematch` (05): only a player of a `finished` game (`404` for anyone else, as reading the game), created through exactly A12's creation path with every other player who acted and whose account still exists picked by `userId`, one seat each (`409 REMATCH_UNAVAILABLE` below the game's minimum; 06 §6.11; the stored options resolved again, 02 §2.1 rule 10, which the test kit now checks), one at a time per finished game (04 `rematch_game_id`, set in the creating batch only while NULL or naming a rematch that ended unplayed, which may thus be replaced), later calls answering `200` with it and accepting the caller's invitation in it; the envelope's `rematch` for the finished game's players; "Accept rematch" and "Go to rematch" for the others; the "added you" push worded "<creator> wants a rematch." (03 §7). Tests: the endpoint's rules (a non-player, an unfinished game, the first call `201`, a later one `200` with the same game, the accept, a deleted account skipped, options that no longer resolve, the creation limits), the repository contract on both adapters with calls racing for one finished game and for the replacement of an unplayed rematch, the route-wide secrecy test, the push text, the test kit's new check against a fixture, the three button states, and a Playwright rematch: two people finish a game, one presses Rematch, the other sees "Go to rematch" and both land on the board | A12 |
| A16 — local previews | M3 | The words board previews plays locally when the shell hands it the game's `public` word list (07 §3, words §10.5): the engine's own `previewViewPlay` (the same `analysePlay` and word check as `validate`, `has()` backed by the list) gives the score, words, bingo and error codes in the server's order at once, with no `POST /games/:id/preview`; no list, a list of another id or a throwing list falls back to the debounced server preview, and Play still goes through `submit`. Off turn a plan's words are also checked against the list, with nothing sent (07 §2). Uses only A14's `BoardProps.resources`; no new request, framework or SDK change. Tests: an equivalence property test (random reachable positions under every ruleset, valid and invalid placements, real and sparse lists: local equals the engine's `preview`), Board tests for a matching list, none, a mismatched id, a throwing list, off turn, and a Playwright check that placing and playing tiles makes no `/preview` request once the list has loaded | A14 |
| A17 — email invites | M4 | Inviting someone who has no account yet, end to end: the invite email (06 §6.3) to every email-invite seat, from the configured provider through the invite-email caps (per inviter, the new-account rate, per address and instance-wide, 06 §6.6, 08 §4) and the suppression list, with the `invites` unsubscribe link and headers (05 §Email links), sent in the background and built, counted and scheduled the same way for every typed address (the inviter's caps counting every typed address, the shared caps only an address that may be mailed, and the `silent` counter otherwise, Q3, review S-1), which the inbound invitation cap now uses too (06 §6.7); the claim when someone completes onboarding with that address and the sweep's claim step (06 §6.4, 03 §8), invisible to every other member; the sweep's lobby-expiry step, so an unclaimed seat's address goes with its lobby (06 §6.5); the players step's note on what an address gets (07 §1.1). Tests: every Q3 case answered and worked alike (an onboarded user, an unknown address, an un-onboarded account, a suppressed address, a capped send; with the duplicate, own-address and invalid refusals), the caps, the email's text and headers, the claim at onboarding and by the sweep with its guards on both adapters, expiry by the sweep, the route-wide secrecy test over a claimed game (two and three seats), the statistical timing suite's creation cases (ADR 0006), and a Playwright game: one person invites an address with no account, the other signs up with it from the invitation email and both play a move. Stays at M4: blocks and `whoCanAddMe` (join links and remove seat: A18), the under-age exit's suppression and `inert` seats (`MIN_AGE`), the generic invitation push and the invitation email to users with nudges on (06 §6.2; since built by alpha A20), bounce and complaint handling, the Admin API's suppression routes, and the sweep's tidy-up of expired `invites` rows | A2, A5, A6, A12 |
| A18 — join links | M3, M4 | A link the creator can drop into a group chat to fill a lobby's open seats (06 §6.8, 08 T24): `joinLink` on create with the URL shown once (`joinLinkUrl`), `POST`/`DELETE /api/v1/games/:id/join-link` to create, rotate and revoke (05), the envelope's `joinLink` for the creator, `POST /api/v1/join/lookup` and `POST /api/v1/join` with their indistinguishable `404`s; 128-bit tokens stored as SHA-256, only in the URL fragment, never logged; links deleted at start, revoke, rotate and every lobby ending, and by the sweep once expired (03 §8); the rule that a game with a live link or a link joiner never starts by itself, and that a lobby decline doesn't end a lobby while a link is live (02 §4); block checks against everyone holding a row in the game, read from `blocks` as specified though nothing writes it until M4; no re-entry after a decline or a removal, through any link; an invitation held by the joiner accepted by joining; the joiner's per-user and per-IP limits and the creator's daily creations (08 §4); and, because T24 relies on the creator removing an unwanted joiner before Start, `POST /api/v1/games/:id/remove-seat` (05) with the lobby's Remove per seat. In the web app the new-game flow's "Add a join link for the open seats" toggle, the lobby's link controls (the link shown once with Share link and Copy link, "Link active until …", Make a new link, Turn the link off, both confirmed while a link works) and the `/join` landing page with its explicit Join and its `sessionStorage` return path through sign-in and onboarding (07 §1). Tests: T24's token tests (hashed at rest, never in a log line or the address bar), the limits, rotate and revoke, no re-entry, the auto-start rule, block checks with seeded `blocks` rows, identical `404`s for every refusal (Q3), the repository contract and the join-vs-join and remove-vs-join races on both adapters, the route-wide secrecy test over a link game, the landing page's return path through sign-in, and a Playwright game: the creator makes a link, a second person opens it, joins, and the game starts when the creator starts it. Stays at M4: link joiners' "Add <name> to your players?" (`canAddPlayers`, `add-player`; since built by alpha A19), so a rematch of a game with a link joiner who was never added answers `INVALID_INVITEES` (06 §6.11); leave (a joined player declines instead); blocking itself and the start's block re-check | A4, A12, A17 |
| A19 — add link joiners | M4 | After a game with someone who joined through a link, the creator can play them again: the envelope's `canAddPlayers` for the creator of a finished game (05), `POST /api/v1/games/:id/add-player` writing creator ↔ that player both ways (never the other players) unless a block exists, which is a silent `204` (06 §6.9, 08 T20), and the finished screen's "Add <name> to your players?" with Add and Not now next to Rematch, which says a rematch needs them added first (07 §1). Tests: who may call it and whom (creator only, finished only, link joiners who acted, another game's player and a non-link player `404` with one body), idempotence, the silent `204` with seeded `blocks` rows in either direction and the listing unchanged by a block, the repository contract on both adapters (both directions, the later time kept, no pair across a block or for a deleted account), the route-wide secrecy test over a link game finished, a rematch working after the add for the creator and the joiner, the prompt's component tests, and a Playwright game: the creator makes a link game, a second person joins by link, they finish, the creator adds them and Rematch starts the next game. Stays at M4: the `whoCanAddMe` setting (everyone keeps A12's default) and blocking itself | A15, A18 |
| A20 — invitation notices | M4 | An existing user who is invited hears of it (06 §6.2): the generic push "You have a new game invitation." (names nobody, `url` `/`, `tag` `invitation`) on A8's sender, at most one per recipient per fixed UTC day (`INVITATION_PUSHES_USER_DAY`, taken in the background only for a recipient with a live subscription), for every `normal` invitation with a user — an onboarded user's typed address, a past opponent picked under `whoCanAddMe = nobody` or in a game that allows AI assistance, a rematch's, and a claimed email-invite seat at onboarding or by the sweep (06 §6.4) — never `hidden` or `inert`; and the invitation email (`invitationNudgeEmail`) to such an invitee who has email nudges on, not suppressed (any reason), category `nudges` with its one-click unsubscribe, at most one per invitation and never on a claim, through A17's invite-email tiers and its one background task, so the work is the same for every typed address (Q3); the Settings note on what email nudges send; turning nudges on lifts the holder's own `unsubscribed` suppression (review P-3); and, because a hidden invitation now also loses its push and email, F-17's fix: the inbound cap (06 §6.7) counts live `invites` rows (each with its seat's id), so lobbies that ended unplayed or seats their creator removed no longer use a target's slots (review S-1). Tests: the push on create, rematch and claim (onboarding and sweep), its daily limit and re-read of the game, nothing for `hidden` or `inert`, the email only with nudges on and its caps, suppression and unsubscribe, the email budget's guard listing, Q3 across every address kind (statements, counters, scheduled tasks and responses) the statistical timing suite's new "known with nudges on" case, the inbound cap over live invitations on both adapters with the three-cancelled-strangers scenario, and a rematch's invitation | A8, A12, A17 |
| A21 — child safety | M4 | The child-safety items the path game needs first (08 §5, Q20): the age confirmation at onboarding (`ageAttested` in `PATCH /api/v1/me`, storing the time and the `MIN_AGE` in force), `needsOnboarding` true while that is missing or below the current `MIN_AGE`, so every existing user is re-prompted once and `onboarded_at` is never cleared; the gated endpoints (06 §5) answering `403 ONBOARDING_REQUIRED` for a re-prompted user too, `add-player` with them (alpha A19 review S-2), and creating or rotating a join link and turning email nudges on joining them (A21 review S-5, S-1); onboarding's completion judged on the stored row in the batch that writes the answers (review S-2); `PATCH /api/v1/me` and the under-age exit counting toward the per-user write limit (review S-3); `POST /api/v1/me/under-age` with its two outcomes (a new account's short deletion, with the address suppressed and its email seats `inert`, in one batch guarded on `onboarded_at`; a re-prompted account's session signed out, nothing deleted) and its `under_age_exit` event; the onboarding screen's age step and "I'm under `MIN_AGE`" choice with the parent/carer message, the re-prompt addressed to the account holder; the `/privacy` page (08 §5), readable signed out, with the operator's `PRIVACY_RETENTION` statement (09 §1); a copy review that nothing markets the service to children. Tests: the gate and the re-prompt on every gated endpoint (join-link creation and email nudges included, revoking a link not), the completion with the answers in parallel and against the exit, and `saveOnboarding` in the repository contract on both adapters, the write limit on both account routes, both exits (rows, suppression, `inert` seats, events, cookie, the parent's account untouched), the race guard on both adapters, the Welcome and Privacy components, and a Playwright sign-up through the age step and an under-age exit. Stays at M4: the sweep's 7-day deletion of un-onboarded accounts, and the rest of account deletion | A1, A17, A19 |
| A23 — blocking | M4 | Blocking someone, for groups and join links (06 §6.10, 08 T20, T24): `GET`/`POST /api/v1/blocks` and `DELETE /api/v1/blocks/:userId` (05 §Blocks; session only, the per-user write limit, unblocking onboarding-gated), who may be blocked judged only by rows the viewer can attribute (review S-1), the block deleting past opponents both ways and making the person blocked's open invitations in lobbies the blocker has joined `inert` in its own batch (S-2, P2-2), and its lobby effects written exactly as a Remove or a Decline only where the blocker can already tell the other's row is theirs (a joined row, or the creator's own pick), at most a per-runtime number of lobbies per call; the accept check (a block with a joined member declines the invitation and answers `404`) with a guard against a block racing an accept or a link join (S-4), and the start's block re-check (02 §4 step 1), which writes an outstanding block effect, the blocker's own Decline or the creator's Remove, as its own transition at the next Start or accept, that call then answering as a lost race (S-3, S2-3); Q29 settled with option (e) (every pick an invitation when a request picks two or more, a rematch's `inert` invitation shown to its holder as `none`); Block with its confirm dialog on the lobby screen, which every invitation row of the game list opens, for an invitation and for a joined player who isn't the creator, and Settings' *Blocked players* with Unblock (07). Tests: the endpoints and their refusals (an address probe gets the stranger's `404`), every lobby effect and the lobbies it must leave alone (Q3), the `inert` update, the accept and start checks and the race guard, convergence past the per-call cap, active games untouched, invariant 6, Q29's creator view and limit parity, both adapters' repository contract, the components, a timing arm, and Playwright for blocking from an invitation and unblocking in Settings. Stays at M4: `whoCanAddMe`, blocking from the finished screen, the explicit pick marker, and the past-opponent residual below | A12, A15, A18 |
| A24 — paths client | M5 | The paths board and its module pieces (games/paths.md §8, 02 §3): the players and turn, the board with the squares' accessible names, the hand with select and rotate, the ghost preview of the tile and every moved marker's trace from the engine's own `movement` with the self-elimination warning and the rule's blocked **Place**, marker-by-marker movement animation replayed from two views (none under `prefers-reduced-motion`), the marker phase's two steps, markers distinguished by shape and Okabe–Ito colour, original SVG tiles, a light and a dark theme of tokens, the options form, rules sheet and history items; `paths` installed in `instance.config.ts` and the root dependencies, so the full kit, the image build and the client bundle checks cover it. Playwright: four people through a join link on screens from 320 px wide (markers, tile turns, an elimination where the hand allows one, resignations to the last marker standing). The M5 engine (alpha A22) and child-safety (A21) and blocking (A23) items it needed are done | A22, A21, A23 |
| A27 — turn reminder | M4 | An inline notice at the top of the game list for a person who has a turn waiting and no way of hearing about it (no push subscription on this device, `emailNudges` off): "Turn on notifications" where push can work, "Add to Home Screen" on iOS Safari outside the Home Screen, "Email me instead" (`PATCH /api/v1/me`), and "Not now" with a per-device `ym.turn-reminder` dismissal (back after 7 days, never after 3) (07 §4, 06 §4). No server change. Tests: each condition and device branch, the dismissal schedule on fake time, storage that throws, the PATCH and its failure | A8, A6 |
| A28 — feedback | M4 | A way for the alpha's players to report problems and suggest ideas from inside the app, for the operator to turn into issues: `POST /api/v1/feedback` (05 §Feedback; session only, onboarding-gated, `kind`, `text`, a route-pattern `screen` and an `appVersion`, the `User-Agent` kept cut to 256 characters, the write limit, 5 / h and 10 / day per user and 200 / day for the instance, 08 §4, T32), the `feedback` table in migration `0003_feedback` (additive: one new table and its indexes, nothing existing touched) deleted with the account (04 §Account deletion), `pnpm ops:feedback` reading a fresh copy of the database read-only, with reporter references keyed by an operator-held key file and escaped text (09 §1.2, docs/deploy.md); the `/feedback` screen with its entry points on the game list, in Settings and as **Report a problem** in a game's menu, the screen pattern carried in history state and the service worker's build version as `appVersion` (07 §1, §4); the privacy page's feedback item (08 §5). Tests: the endpoint's validation table (kinds, lengths, control characters, screen patterns that must be refused: URLs, ids, queries, tokens), the gate, both limits and nothing stored when refused; the repository contract on both adapters, account deletion included; the export's filters, read-only open, fields, escaping and that no address or name is printed; the screen, its entry points and the worker's answer; a Playwright check that a signed-in player sends an idea from the game list and the row is stored. Stays at M3: `GET /api/v1/admin/feedback` for Workers (09 §1.2). Not planned: screenshots or attachments, feedback while signed out, emailing the operator on new feedback | A1, A21 |
| A29 — thumb-zone layout | M3, M5 | The hand-hold rule (07 §5): people look at the top half of a phone and control with the bottom half, so the controls there never move between taps and need no scrolling. The game frame loses its header bar for a floating, safe-area-aware menu button (at least 44 px, "Menu") whose menu starts with "Your games" and "New game" (07 §1); the separate turn line goes from the paths, pairs and words boards, the highlighted player carrying the turn (filled, underlined, a hidden "Current turn: " before the name for screen readers, one hidden live announcement); the paths and words status lines live in a block of fixed size sized to the longest message at 320 px (messages shortened, never clipped; what does not fit is visually hidden and still announced); the words rack is one row; the paths board gives way to the screen's height so the hand and buttons fit a 360 × 640 phone with 2 and with 8 players. The never-moves rule is measured for the Paths tile phase and the Words rack only; the Paths marker phase and the Pairs cards are backlog. Tests: the board and frame unit tests, the style rules, the text-length bounds, and Playwright measuring the bottom controls' boxes before and after turns and tile choices (paths) and while tiles are placed (words), and their places in 360 × 640 and 390 × 664 viewports, both themes | A24 |
| A30 — child profiles spec | M7 | The child-profiles design (06 §9) and its slices below, spec only: the `CHILD_PROFILES` setting (off by default; it removes entry points, never the rules of a game with a child), adult confirmation and consent, child profiles managed by one adult, adult-made pairing codes, households and household links with per-link, per-child consent, the household step-up window, the rules for games with a child, the adult's view, threats T33–T40, and the legal points left open as Q20's sub-items. (A31 is a separate slice; the child-profile slices start at A32.) | — |
| A32 — child profiles groundwork | M7 | Legally neutral; everything off by default. `CHILD_PROFILES` and `ADULT_AGE` (with `ADULT_AGE_FLOOR`, checked only with the setting on) and their startup checks (09 §1); one additive migration: `users.kind` `child`, `users.adult_attested_*` and `child_consent_*`, `sessions.household_step_up_until`, `pairing_codes`, `household_links`, `household_link_children`, `household_requests` with their partial unique and other indexes (04); `childProfiles` in `GET /api/v1/config`, `kind: "child"`, `adultName`, `adultAttested` and `managesChildren` in `GET /api/v1/me` and `adultAttested` in `PATCH` (05); the route table's Child column with `403 CHILD_NOT_ALLOWED`, deny by default, with `POST /api/v1/games` and `…/rematch` still denied to children until A36 opens them, and `PATCH /api/v1/me`'s `settings.theme`-only rule for children (`400` for unknown keys first); a child's onboarding and suspension derived from its adult (06 §9.5, §9.11); the setting-on under-age message (06 §9.1); with the setting off every 06 §9 route the unregistered `404`, the new fields refused or absent and a child session `401`. Tests: config refusals, the migration on both drivers and `pnpm db:check`, the route-enumeration test with a child session seeded through the repositories (both runtime builds), the setting-off table, the pause and suspension rules, 04 invariant 8's checks | A21 |
| A33 — managing child profiles | M7 | Legally neutral behind the setting; the consent text and the privacy page's "For kids and grown-ups" section are marked placeholders. `GET`/`POST`/`PATCH`/`DELETE /api/v1/household/children` (05 §Households) with ownership of every id resolved before the gates (**adult**, **onboarded**, open, the strictest among a `PATCH`'s fields; 06 §9.2): the consent record with `CHILD_CONSENT_VERSION` and its renewal (`consentRequired`, `403 CONSENT_REQUIRED`, `consent: true` on `PATCH` as an **adult** action); `POST /api/v1/me/step-up/otp` for the `child_create`, `household` and `child_pair` purposes with their templates (06 §7, §9.2; the token purposes stay M3's), the household step-up window and `403 STEP_UP_REQUIRED`; `LIMIT_CHILDREN_PER_ADULT` and `LIMIT_CHILD_NAMES_30D` as guarded inserts, display-name rules, `notifications`; **account deletion's game steps (04 §Account deletion step 2: resign, the decline rule, cancel, leave) for child profiles**, so a deleted child never holds up a game, with children deleted before their adult and the deletion notice email under the household notice cap (08 §4.2, `LIMIT_HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY`, in the startup sum); the `child_created` and `child_deleted` events; with the setting off, the reduced routes (list, delete) for a managing adult; Settings › Household's adult-age confirmation, consent screen, Add a child, rename, settings and delete, and the reduced Household with what exists so far (list and delete; A34 adds devices, A36 games) (07 §1). The suspension effects on children (06 §9.11) come with the admin suspend and unsuspend routes (05 §Admin API, M3), not here. Tests: each route's validation, ownership before every gate (another household's child id answers `404`), gates per field and limits (concurrent creations), step-up purpose binding and the window on fake time, consent required, stored and renewed, deletion and its game steps and cascade on both adapters, the setting-off case for its routes, the components | A32 |
| A34 — pairing and child sessions | M7 | Legally neutral behind the setting; child-facing copy is a marked placeholder. Pairing codes (06 §9.4): `POST …/pairing-code` (**adult**: step-up code, window or a sign-in in the last 15 minutes; `child_pairing_code_created`), `pair/v1`, `POST /api/v1/auth/pair` with its eligibility rule, parity, limits and alert, the redemption notice emails (the child's adult, and the adult of a child whose session it ended) under the household notice cap, child sessions (30 days sliding, 180 at most, 3 per child, the eviction a complete revocation), the handover that ends a device's earlier session, the devices list and sign-out (`child_paired`, `child_device_signed_out`), also in the reduced Household with the setting off, `logout-all`'s `signOutChildren` deleting the children's sessions and live pairing codes, the sweep of expired codes; the `/pair` screen, Use this device, the child notice and child mode (07 §1), the child's sign-out warning. Tests: T33, T35 and T36's (expiry, reuse, redemption races on both adapters, eligibility, parity, limits, the notices, no code in any log, lifetimes on fake time, eviction, handover), every forbidden route and field for a child session, the setting-off case for its routes, and a Playwright check: an adult makes a code, a second browser context redeems it and sees the child notice and the child's empty game list | A33 |
| A35 — household links | M7 | Legally neutral behind the setting. 06 §9.6: requests by past opponent, linked adult (a no-op) or typed address, keyed by what was typed or picked (a pick after a typed request to the same person `inert`), with Q3 parity (statements, counters, responses and a statistical timing arm, ADR 0006); `inert` delivery (a block, the target's inbound cap counted at sending without blocked senders, a typed address whose person already has a request or link); the claim at onboarding and the sweep's claim pass with their block re-check; approve (clearing any children rows left for the pair, guarded on no block, the other requests between the two), `fromUserId` in `received` for the request's Block, the silent decline that keeps the row, withdraw and unlink, `LIMIT_HOUSEHOLD_REQUESTS_LIVE` as a guarded insert, the expiry sweep; per-link, per-child consent (`household_link_children`, `PATCH /api/v1/household/links/:userId` with its gate per field, deletes only without the gate and inserts guarded on the link, `child_link_access_changed`); the block extension to children, a block deleting a link and making requests `inert`, the household blocks routes (`…/children/:id/blocks`, list, block and unblock for a child) and the unblock gates (**adult** with the step-up for an adult who manages a child, `403 NOT_ALLOWED` with the setting off, `household_unblock`); `GET /api/v1/players/household`'s linked entries (A36 builds the route with the household's); the `household_link_changed` event; the game list's *Requests* and Settings › Linked households (07 §1). Tests: allowed() as a table, ownership before every gate, a stale children `PATCH` never re-adding a child and an add racing an unlink leaving no row, Q3 parity for every address kind (a typed address after picking its owner and the reverse, a linked adult's address, a decline, the target's deletion), the caps, claims, approval with a stale adult confirmation or racing a block, per-link consent (a second parent sees only the children ticked for them), blocks either way by every household member, the setting-off case for its routes, the components. Also the parts of 06 §9.7 that depend on links, moved here from A36 (2026-12-05): the creator's picks through the household's links, the lobby effects when an unlink or an untick makes a pair no longer allowed, the accept and Start races against an unlink and an untick, T37's y1/y2 case, lifting A36's refusal of a block within one household now that the household blocks routes can undo it (open-questions Q20; the unblock gates above), and a Playwright game: a second adult links, the child plays through the link, and the second adult and the child play a Pairs game to the end | A36 |
| A36 — games with children | M7 | **Before A35** (re-sliced 2026-12-05, so a child can play its own household first): until links exist, `allowed()` admits only the child's own household (its adult and the adult's other children), and the link-dependent parts — picks through links, the lobby effects of an unlink or an untick and their races (an accept or a Start against either), and T37's y1/y2 case, which needs two links — move to A35. A36 builds `GET /api/v1/players/household` with the household's entries (an adult's own children; a child's adult and siblings), and A35 adds the linked ones. Bearer tokens and AI seats don't exist yet (M3, M8), so the token refusal and `CHILD_RESTRICTED`'s `agents` are built with them. Legally neutral behind the setting. Opens `POST /api/v1/games` and `…/rematch` to children. 06 §9.7: creation and rematch with a child (allowed() for every pair, the creator's adult picks limited to past opponents, the household's links and a picked child's adult, picks only, `400 CHILD_RESTRICTED` with `gameType`, no tokens, no uploads, always invitations, never `hidden`, the three-step check order, a rematch of two never auto-joining), the manifest's `freeText: false` with `games:verify`'s check (only `enum`, `const` or the SDK's probed closed-set annotation; arrays of closed strings marked or refused), the instance config's `childProfiles: true` that `games:verify` refuses without the declaration, `childProfiles` in the catalog, declared and marked for the first-party games that qualify (02 §7.2, §7.3); the accept and Start backstops with the household guard (03 §5.2, every pair of the joined members and the actor) and the lobby effects when a block makes a pair no longer allowed (two children's tie-break by joining order, then `user_id`), with a block within one household refused (`403 NOT_ALLOWED`) until A35 can undo it (open-questions Q20), no past opponents with a child, the rules holding with the setting off (06 §9.1), a child's pushes gated by `notifications` and the setting, the turn-nudge and invitation emails naming no one in a game with a child, no feedback from a child; the adult's view (06 §9.9): the child's games with the public summary and players as the child sees them, Take <child> out of this game (Cancel for its own lobby), in the reduced Household too; the new-game flow's household picks and its game-type rule (07 §1); its upload rule ("Games with a child profile use the built-in word lists.") is deferred: no type that can seat a child takes uploads, and the SDK hook it needs comes with the first that does (the server's `INVALID_OPTIONS` refusal is built). Extends the route-wide secrecy test to 04 invariant 4's new clause and updates the project `CLAUDE.md`'s hard rule on what game data reaches clients to match it. Tests: every rule on both adapters with the transition races of an accept or a Start against a block (including a starting accept against a block between two already joined), and the three-step order (T37), the `freeText` check's failures (a `pattern`-only string, an unmarked array) and a marked package without the declaration, the setting-off cases (join link, Start, finish, push), every email template with a child seated, the route-wide secrecy test over the household games route (an adult who plays their own child sees only the public summary), 04 invariant 8, and a Playwright game: an adult adds a child, pairs a device, and the adult and the child play a Paths game to the end | A34 |
| A37 — child profiles: legal copy and decisions | M7 | **Waits for the legal sign-off of Q20.** The approved wording replaces every LEGAL placeholder (adult confirmation, consent, the child notice, the privacy page's "For kids and grown-ups" section and audience statement; 06 §9, 08 §5), and whatever the review decided differently from Q20's recommended defaults is built: a child marker, the inactive-profile sweep and its warning email (06 §9.11, under the OTP caps, naming no child; only then does the privacy page mention it), a confirming email to the adult, a download export, other retention periods. Tests: the copy review, the privacy page's components, each decided rule | A36 |
| A38 — enable child profiles on an instance | M7 | **Waits for A37 and the legal sign-off.** `CHILD_PROFILES=true` on the proof-of-concept deployment (09 §4), the operator section of `docs/deploy.md` (keep it off unless reviewed), a short privacy-impact note for the operator, and the acceptance on real devices: a child's iPhone home-screen app paired by typed code, household and linked games, a device signed out, a profile deleted | A37 |

Not in the alpha, kept at their milestones: API tokens, the Admin API (operators use
`ADMIN_EMAILS` and the database), AI assistance, realtime (the alpha refetches on focus and on a
short poll while it's someone's turn to see), turn timeouts, reminders and every sweep step but
A6's email nudges, A17's invite claims and lobby expiry and A18's join-link expiry, leave, the `whoCanAddMe` setting (A12 gives
everyone its default), blocks (but A23 builds them), the
sessions list, account deletion's game steps, `MIN_AGE`, the rest of M4's settings and the polish pass (dark mode itself follows the device, and A9 adds the override). Security
controls for what the alpha ships are not cut: every slice meets 08 for its own surface, and the
M2 acceptance (including the iPhone home-screen check) is completed by A1 and A5.

**Accept:** two people sign in on iPhones by emailed code on the proof-of-concept deployment, one
creates a words game and adds the other, and they play it to the end; the slices' own acceptance
tests are green in CI.

## M3 — Framework + play words
- Cookie plus bearer on one request is refused on every route (05 §Conventions): done in M2b, so
  bearer tokens inherit it.
- Framework in `packages/server`: games registry, generic `games` / `game_players` /
  `game_actions` / `game_resources` / `past_opponents` storage, membership rules, lifecycle (lobby,
  auto-join of past opponents vs invitation per `whoCanAddMe`, accept, remove seat, start with seat
  order and block re-check, decline, leave, resign, cancel, lobby expiry), `toAct` sets and per-seat
  clocks, framework turn timeout with reminders and sweep, final views and summaries, stored
  `describe` text and the history endpoint, option resolution with remembered options, resource
  authorisation (framework `DICTIONARIES_*` config) and the `serverOnly` lookup reservation, module
  config isolation, catalog/config/health endpoints, error table (05 §Errors), all under `/api/v1`
  with the OpenAPI document and the per-game-type schema endpoint.
- The type-level test of 02 §7.4: the SDK's client-facing API schemas (`GameEnvelope`,
  `SubmitResult`, …) and the types `@your-move/api-client` generates from the routes that register
  them are mutually assignable (the routes arrive here, so the test does too).
- Game packages for real: `words` and `example` installed through `instance.config.ts`, the
  generated registry and client import map, `ENABLED_GAMES` filtering, `pnpm games:check-db` and
  the Node startup check, orphaned-game runtime behaviour (`409 GAME_UNAVAILABLE` lands before any
  game route, so a game accepted as orphaned in M2 can never be played; until M3 nothing cancels
  it), the rules
  endpoint; **a game package built outside this repo (the M1 scratch package) installs into a
  local instance** and plays. `games:verify` supplies the instance's installed dictionaries to the
  kit as resources, so the instance gate exercises the real word lists (until then the words
  engine's `test.resources` carries its kit word list, words §10.6). Measure the real dictionary's
  `has()` on 15-letter words, the longest lookups a play can make (words §10.6 worst cases).
- API tokens (06 §8): creation with per-purpose step-up codes, scopes (`read`, `play`,
  `games:create`, `join`; exclusive `admin`), the consolidated route-scope table enforced from
  `x-scope` with a deny-by-default route-enumeration test, `ym_pat_` format, HMAC storage, bearer
  auth (Origin-exempt, no cookie+bearer, header only), per-token limits, revocation incl.
  logout-all, the creation emails; a token request that picks a child profile `403 NOT_ALLOWED`
  (06 §9.7 rule 2, deferred from alpha A36), with its test; `aiAssistance` option with its default rule and
  `403 AI_NOT_ALLOWED` on human seats, `via` recorded and shown in history (02 §9.3).
- Admin API (05 §Admin API) with admin tokens only: `admin_audit` with `actor_key`, `status`, user
  lookup, suspend/unsuspend (incl. cancelling the user's lobbies), revoke sessions, delete user,
  cancel a game (operator cancel, 02 §4), audit read, and `GET /api/v1/admin/feedback` (the
  Workers form of alpha A28's `pnpm ops:feedback`, 09 §1.2, its reporter references keyed with a
  key only the operator holds, review A28-P-1/S-1); `pnpm admin:*` client reading
  `ADMIN_TOKEN_FILE`.
- With API tokens: a test that a bearer token of every scope gets `403 INSUFFICIENT_SCOPE` on
  `POST /api/v1/feedback`, which is session only (05 §Token scopes; alpha A28 review S-6).
- Game shell UI: new-game flow (game picker → module options form → players), game list across
  types, lobby screen, game frame (header, menu, history drawer, finished/ranking screen), lazy
  module loading. When the web app first imports the generated client map, set
  `WEB_BUNDLES_GAME_CLIENTS` (scripts/src/games/inputs.ts) to `true`, so the bundler-input check
  requires every client entry in the web build's record (02 §7.3).
- `rng` stores `[max, value]` pairs so replay detects a changed draw range (`game_actions.rng`
  and `games.setup_rng`, 04; M1 review P-20).
- Words client module: board UI — drag & drop + tap-to-place, zoom, blank picker, live preview, shuffle/recall,
  swap/pass dialogs (resign is the shell's menu, 02 §3). The words engine exports a view-level play analysis for the board UI,
  so local previews work from the `View` alone (the engine's own analysis takes the secret state).
- Realtime: `UserChannel` DO + Node hub; refetch on visibility.
- Built-in dictionaries served through `DictionaryProvider` (03 §10): the asset-fetch `loadText`
  reads the whole body inside the load, has a timeout, and its failures are negatively cached
  briefly (M1b review S-5).
- **Accept:** transition race tests (03 §5.2 list: exactly one wins and no partial writes, both
  drivers); framework tests run with both `words` and the reference module (proves no game-specific
  code leaked into the framework), covering with the reference module: start below max, decline in
  the lobby and before/after first action (ending `declined` with no ranks and `final_views`, vs
  `out_reason = declined` excluded from the ranking, vs resignation), a timeout before a first action
  (same rule), leave, remove seat (foreign `playerId` → `404`, own row refused), cancel, lobby
  expiry, the lobby `declined` check running only on decline/leave (never on remove), `validateStart` failure
  at create, at Start and on an automatic start (trigger still succeeds), per-seat timeouts in a
  multi-seat phase (one transition per seat, stops once the game ends), reminder reset on clock
  restart, sweep idempotence, elimination shown as `out`, past-opponent pairs only between players
  who both acted;
  membership tests (users who left or were removed before start get `404`, `yourSeat` from the
  renumbered row); `whoCanAddMe` tests for both settings; a decline before a first action by the
  creator and by others (record says "declined", never "resigned"); `checkConfig` failing startup;
  the invite-claim races (03 §5.2); Playwright two-player full words game
  on WebKit iPhone viewport; route-wide secrecy test (04 invariant 4, incl. only the viewer's
  `final_views` entry); WebSocket upgrade Origin and session revocation tests;
  body-size/placement/socket-cap limits tested; p95 move latency measured; token tests (scope
  enforcement on every route, session-only routes refuse tokens, revoked/expired → `401`,
  cookie+bearer → `400`, token moves in an `off` game → `403 AI_NOT_ALLOWED` and in an `allowed`
  game shown as AI-assisted, preview allowed to a `read` token in an `off` game and drawing on the
  lookup budget, tokens never add email invitees, no CORS headers, tokens rejected in query strings
  and on the WebSocket; a token that accepts an invitation through `POST /api/v1/games/:id/rematch`
  needs `join` as well as `games:create`, 05 §Token scopes); admin tests (non-admins and non-admin tokens get `404` on every admin route
  and aren't audited, admin tokens are exclusive and ≤ 30 days and notify every admin, every
  admin-principal request audited, lookup never echoes the email, suspension revokes sessions and
  tokens and sends the suspension notice instead of a code, `reason` never reaches players, the
  admin OpenAPI document isn't served publicly); the same API contract suite green against the
  Node and Worker builds; the web app uses only `@your-move/api-client`; `Authorization` absent from
  app logs.

## M4 — Invites, join links, notifications, polish
- Email invites beyond alpha A17 (which built the invite email, the caps and suppression, the
  claim at onboarding and in the sweep, the sweep's lobby expiry and the unsubscribe route): the
  under-age exit's suppression and `inert` email seats, the Admin API's suppression routes, and the
  sweep's tidy-up of expired `invites` rows; Q3's identical responses for every email case kept.
  With the under-age exit and account deletion, decide what happens to an address's
  `unsubscribed` row once turning nudges on has lifted it (alpha A20 review P-3): deleting the
  account doesn't restore it, so either re-write it on deletion or have the invitation email
  ignore `unsubscribed` while nudges are on and leave the row alone (review A20-S2-2).
- Serialise the inbound invitation cap's check (06 §6.7) inside the create batch, so creations
  racing for one target can't all read the same count of live invitations (alpha A20 review
  P2-2, S2-1).
- Join links beyond alpha A18 (which built the fragment tokens, create/rotate/revoke, the landing page with
  explicit Join and `sessionStorage` return path, the rate limits, block checks against every member, no
  re-entry after decline/remove, and remove seat; link joiners' "Add <name> to your players?" is
  alpha A19): no re-entry after **leave** once leave exists.
- Past opponents (picking them, auto-join and `GET /api/v1/players/recent` are alpha A12, link
  joiners' "Add <name> to your players?" alpha A19; the `whoCanAddMe` setting is here), blocks
  (built by alpha A23; blocking from the finished screen's players is here, and so is review
  A23-S-5's residual: consider keeping a blocker listed in the blocked person's "People you've
  played", their pick then becoming a silent `inert` invitation, so the pair's disappearance
  stops telling either of them about the block — which needs 04 invariant 6 restated, since the
  pair's rows would outlive the block; and writing a block's outstanding lobby effects from the
  sweep rather than at the next Start or accept, review A23-S2-3), sessions list, account deletion (resumable).
- **Before the path game (08 §5, Q20)** (built by alpha A21): `MIN_AGE` confirmation at onboarding (its re-prompt
  gates `POST /api/v1/games/:id/add-player` too, like game creation; alpha A19 review S-2), the
  "don't use your full name" warning, privacy page wording about children playing through a parent's
  account, and a copy review that nothing markets the service to children.
- Web Push and optional email nudges: built in the alpha ("your turn" and "game over" by A8, the
  auto-join push by A12, "It's your turn" emails by A6, the generic invitation push and the
  invitation email to users with nudges on by A20, 06 §6.2); M4 adds only what the settings and
  blocks below change about them.
- With bounce/complaint handling (09 §2): Settings tells a user with email nudges on when their
  address is suppressed as `bounced` or `complained`, so the toggle isn't silently ineffective.
  The alpha writes no such rows, and an `unsubscribed` row doesn't stop nudges (alpha A6 review
  P-3 and S2-1, 2026-11-25).
- The dark theme's manual override is alpha A9; accessibility pass (the install guide banner is alpha A7; the update toast is built).
- Docker deployment: `apps/node/docker-compose.tunnel.yml` (the proof-of-concept deployment behind a
  Cloudflare Tunnel, Q6) and `docker-compose.caddy.yml`, with the two-network layout and `*_FILE`
  secrets (09 §4), deploy docs (incl. the `gmail` operator setup, 09 §2), backup docs.
- `gmail` email provider (OAuth refresh token, `gmail.send` only) and the shared MIME builder.
- **Accept:** push received on an installed iPhone (first shown by alpha A8); invite → signup → game appears; account
  deletion (with step-up code) leaves opponents' history intact and passes with `foreign_keys=ON`;
  push-endpoint allow-list tests (T12, alpha A8); unsubscribe token + RFC 8058 one-click tests (T17);
  `invite_email` cleared on terminal states and no raw address in `invites`; join-link token tests
  (T24), incl. that tokens never appear in server logs and that a game with a live link or a link
  joiner never auto-starts; link joiners become past opponents only via the creator's
  confirmation; inbound-cap tests (per creator and total, `hidden` invitations listed only under
  *Hidden invitations*); **Q3 parity**: adding an onboarded user, an unknown address, an
  un-onboarded account, a suppressed address, an over-cap address, a blocked user and an address
  of a user already added in the same request by email gives identical responses and statistically
  indistinguishable timing — and stays identical after the creator **removes** the seat, after the
  per-pair caps are hit with the same address, and when an invitation is claimed (no version
  bump or realtime event for other members); rows never joined show no name or id in any state;
  blocked pairs: never written as past opponents (04 invariant 6),
  only a creator↔`userId` block → `INVALID_INVITEES`, while a block between invitees (picked or
  typed) or with a member gives an `inert` seat and an identical response (Q3 parity), after a
  remove or decline every row shows only its state to the creator; claims apply the full block rule
  and keep the delivery the inbound cap gave at creation, never claim an `inert` row or a second row for the same user, and
  retry on a version change; the sweep claims seats for invitees who onboarded during creation;
  `add-player` with a block is a silent `204` no-op (alpha A19, kept green once blocks are written);
  **before anything can write `blocks`**: Q29 is settled (with two or more picked past
  opponents in one request every pick is an invitation, so no pick's state reveals a block between
  them; 06 §6.1), with a test that replaces A12's test of today's behaviour (done by alpha A23); an explicit pick
  marker on `game_players` (e.g. `invited_via`) to replace A12's inference from `invite_email`,
  which also lets the (creator, `userId`) pair count every picked row safely (the stricter count
  of review P-6, reverted in A12 round 2 because typed rows lose their address while live, 05);
  lobby endings and lobby events other than auto-join and invitation send no push or email, the
  invitation push names nobody (T18; tested since alpha A20, kept green with blocks and
  `whoCanAddMe`); unsubscribe GET/POST e2e on both targets with the service worker active; onboarding:
  `403 ONBOARDING_REQUIRED` on game list, create, accept, join lookup and join until done, invites
  claimed only at onboarding completion, "I'm under `MIN_AGE`" deletes the account, the sweep
  deletes un-onboarded accounts after 7 days (never re-prompted ones), raising `MIN_AGE`
  re-prompts and gates the same endpoints, and `POST /api/v1/games/:id/add-player` with them,
  like game creation (alpha A19 review S-2), "I'm under" for a re-prompted user only signs out that
  session and deletes nothing (deletion still needs the step-up code); display-name rename limit; blocking a lobby co-member
  removes or declines the seat where the blocker can tell it is theirs (alpha A23); tunnel deployment: `TRUST_PROXY=cloudflare` with `TRUST_PROXY_PEERS`
  (foreign peer → `400`), the container health check passing without `CF-Connecting-IP`, no
  published ports; MIME builder tests with hostile display names (T14); `*_FILE` secrets.

## M5 — Paths game
- Requires the M4 child-safety items to be done.
- `@your-move/game-paths` package (02 §7), installed through `instance.config.ts`; the
  writing-a-game guide revised with anything learned.
- `paths` engine (games/paths.md): tile-set generator (35) and canonical ids, notch/rotation/edge
  maths, marker phase, movement, collisions, self-elimination rule, skipping empty hands, deck
  exhaustion + draw-order token, ranking.
- `paths` client module: responsive board, hand with rotate, ghost path preview, movement
  animation, two-step marker placement, colour-blind-safe markers, accessible names; original SVG
  art.
- **Accept:** passes the generic test kit at 2, 3, 5 and 8 players (CPU budget included, T25);
  module rule tables (games/paths.md §9); Playwright 4-player game via a join link on iPhone
  viewports down to 320 px wide, **with touch emulation** (`hasTouch`, `isMobile`) in every
  context (alpha A24 does this).
- The writing-a-game guide revision (first bullet) is deferred to M5's close, once the paths
  client has been through review.

## Pairs game (proposed)
Proposed (2026-11-29), not scheduled: the memory game the owner asked for as a third,
family-friendly game, specified in games/pairs.md from the design note in §Later ("Pairs" is a
working name, Q32). Children play through a parent's account (Q20); the child-safety (alpha A21)
and blocking (A23) items paths needed are done. Its only framework change is the kit's check of
`hiddenFromEveryone` (below). Proposed: **an engine slice, then a client slice**, each a branch
with its own review, as paths was built (A22, A24):
- **Engine slice**: `@your-move/game-pairs` (02 §7) with its engine and manifest, not yet installed:
  the grids, the faces in play and the layout (§1, §2), the two-card turn with a match's extra turn
  (§3), the view rule of §4 (every seat sees the same; a missed pair shown until the next first
  card, then gone from every view), leaving mid-turn (§5), the endings with the move limit and the
  ranking (§6), options (§7) and the contract of §8: records with no card in them, the schema
  bounds, `hiddenFromEveryone`, the `perturbHidden` of §8.7, a uniform `randomAction` that reads no
  face, and `maxActions` derived from the move limit. In the testkit and SDK (02 §6.3): the kit
  checks, for a module that sets `hiddenFromEveryone`, that every seat and the public get identical
  view JSON at every step in progress, with a broken fixture (a hand game that sets the flag) it
  must fail, and a second fixture where every seat sees the same view but the public's differs,
  with the flag set; the existing kit test that "counts a deck-only perturbation" (in
  `packages/testkit/src/kit.test.ts`) rewritten so its fixture's view is no longer per-viewer; the
  SDK's TSDoc for the flag and the writing-a-game guide say the same (review PS-S-2, PS-P-3,
  PS-P2-2); and a testkit changeset with a migration note, since a stricter kit check is a
  breaking change for a module that set the flag loosely (02 §7.4). **Accept:** passes the generic test kit at 2–6 players on every grid (CPU budget
  included, T25); the rule tables, invariants and oracle test of pairs §10.
- **Client slice**: the board of pairs §9 (cards sized for 320 px with 44 CSS px targets, the
  compact players area, the reveal of the missed pair when a turn opens, the `role="grid"` board
  with accessible names for positions and faces, keyboard play, `prefers-reduced-motion`, a light
  and a dark theme, the 18 original face drawings and the card back, and no face kept in the DOM or
  the accessibility tree once the view drops it), the options form, rules sheet and history items;
  in the shell, a refetch on `pageshow` with `persisted`, for every game; `pairs` installed in
  `instance.config.ts` and the root dependencies, so the full kit, the image build and the client
  bundle checks cover it. **Accept:** Playwright, three people through a join link on screens from
  320 px wide with touch emulation: a match and its extra turn, a miss whose pair the next player
  sees and whose cards hold no face markup on any player's page after that player's first card, a
  resignation mid-turn turning the card back, and play to the end; every card measured at least
  44 CSS px; the whole board visible at 320 × 568 for 2–4 players on every grid. **Depends on** a
  chores slice, before this one installs pairs, that makes the full kit affordable in CI: the kit
  checks each distinct view once per step, `games:verify` is sharded, and a `test:games` CI job
  runs it (review A25-P-1: with pairs installed the full kit took 27 minutes locally; the kit's
  game counts stay as 02 §6 fixes them). Alpha chores 12 did this; the shards cover every
  installed game, so installing pairs adds no CI job, but this slice re-measured the shards with
  pairs installed. The first runner measurement (pipeline 82926) fits runner ≈ 303 s + 4.3 × local, so
  `test:games` now runs 8 shards (slowest 208 s locally, mean 143 s, about 20 minutes on the fit) with
  a 35-minute timeout; that the runner runs eight at once is unproven (11 §9, docs/deploy.md "CI
  runners"). Alpha A26 built this client slice. A later chores slice takes the stronger
  `hiddenFromEveryone` check (review A25-S2-1, 02 §6.3): under the flag, the summary and the
  `validate` and `preview` answers a seat to act gets must depend only on the view, which the kit
  checks with a per-combo map keyed by the view JSON, the seat and the action (keys hashed, the
  map capped), failing on two different answers under one key. The same slice takes three kit and
  CI items from the review of alpha chores 12: under the flag, at each secrecy sample, the kit
  also checks that one sampled other viewer's view of the perturbed state equals the view that
  viewer was served (CH12-S-1; the view tally it skips under the flag built those views without
  comparing them); each combination's isolation check also interleaves one game of the next
  combination, so state a module keeps between option sets or seat counts is caught too
  (CH12-S-3); and `test:games` shares the `.runner-report` anchor with `test` instead of its own
  failure report (CH12-P-12).

## M6 — Bring-your-own dictionaries
- `BlobStore` (R2 / filesystem with key and path checks), `dictionaries` table, `serverOnly`
  distribution path, byte-sized LRU cache, resource authorisation for uploads.
- Upload pipeline (client-side normalise/sort/gzip, temporary key + streamed server validation +
  commit, removals applied), quotas (per-user incl. deleted-but-unpurged, instance-wide, account
  maturity), My word lists screen, picker integration, debounced server previews with per-word
  lookup limits, help page with official sources.
- Operator dictionaries through the Admin API (`POST`/`DELETE /api/v1/admin/dictionaries`) and the
  `pnpm admin:dict:add` / `admin:dict:delete` clients; admin email-suppression endpoints.
- **Accept:** a 280k-word list uploads and plays end-to-end on both targets; no route returns
  `serverOnly` contents, blob keys or hashes (route-wide test); using another user's or a deleted
  upload in a new game returns the same `400 INVALID_OPTIONS` (`detail.code = UNKNOWN_DICTIONARY`) as a nonexistent id; an off-rack
  play never yields `INVALID_WORDS`; zip-bomb and oversized uploads rejected while streaming;
  orphaned blobs swept; quota counts deleted-but-unpurged uploads; delete-while-in-use keeps
  existing games working and the sweep purges afterwards; upload CPU measured on Workers;
  the global removals (`removals-global.txt`, from the dictionary build's index) are applied to
  uploaded and operator lists, and each stored list's word count, alphabet, hash and size are
  recomputed from the cleaned text (M1b review S-2); validation streams with the 16 MB
  decompressed cap, stops early at the 500,000-word cap (`checkWordList`'s `maxWords`),
  short-circuits on an over-long line, and runs outside a Workers Free request if a request
  can't afford it (M1b review S-3).

## M7 — Accounts for children (child profiles)
- **Specified** in 06 §9 by alpha A30 (2026-12-02) and built by alpha slices A32–A38 (the table
  above), each behind the operator setting `CHILD_PROFILES`, off by default, so the code is merged
  before the legal review and the live instance offers nothing until A38. A32–A36 are legally
  neutral; A37 (the approved wording and any decision that differs from Q20's recommended
  defaults) and A38 (turning it on) wait for the legal sign-off of Q20's sub-items. (The
  minimum-age confirmation and parent-account guidance shipped with alpha A21.)
- **Accept** (A38): a parent adds a child profile, signs it in on the child's iPhone home-screen
  app with a typed pairing code, links with a second adult and lets the child play through that
  link, and the child plays a game with that adult and with a sibling; the parent sees the games, signs the device out and deletes the
  profile; nobody outside the two households can see or reach the child; with the setting off, an
  instance behaves exactly as before.
- Child profiles get **no messaging of any kind**. The only form a child could ever use is the
  quick-messages idea (§Later), if it is ever built, under the conditions recorded there.

### Proposal: household profiles (2026-11-28, superseded)
Superseded by 06 §9 (alpha A30, 2026-12-02), kept for the record. What the design took and what it
didn't: child profiles under one adult account, created and named by the adult with a separate
adult age, and a strictest "only my household" default (taken); adult profiles sharing one email
(left out, Q20c: one email is one adult; anyone with the inbox could use every profile); one code
per profile in the sign-in email (replaced by an adult-made pairing code, for the 06 §3 problems
listed at the end below, Q20d); allow-lists of addresses and whole domains (replaced by household
links both adults approve, which never reveal whether an address has an account and admit no open
domain); an activity log (replaced by a view of current data, nothing new recorded, Q20k).
Everything below is as proposed then.
- **Profiles under one email**, like a streaming service's household: an email address would hold
  one or more profiles, each adult or child, each with its own display name, games and settings.
- **Child profiles** would be created and named by an adult profile that has confirmed it is an
  adult (a separate, higher age than `MIN_AGE`). A child profile would have no email of its own and
  nothing else collected about the child.
- **Sign-in:** an alternative to Q20 (b)'s code the adult generates on a device. The household's
  sign-in email would carry one code per profile, each naming its profile; the adult reads the right
  one to the child, who enters it on their own device. The sign-in page would answer exactly as for
  any address (Q3); profile names would appear only in the email. A child session would not reach
  the household's settings, other profiles or account deletion.
- **Who a child could play with:** per-child and household-wide allow-lists of email addresses (and
  optionally whole domains, e.g. a school's), plus a strictest setting, "only this household". A
  child would play with another household's child only if both households allow each other. An
  open-signup domain (a public webmail provider) would allow everyone, so such entries would be
  refused or warned about.
- **Join links:** a child profile could join only a game whose creator its allow-list permits.
- **Activity log for the adult:** every invitation, game, and player the child meets would be logged,
  readable by the household's adult profiles, with a stated retention.
- **Open points for the privacy review:** consent and age assurance for the adult under the laws
  that apply (for example Australia's Children's Online Privacy Code, the UK Age Appropriate Design
  Code, COPPA); what the activity log keeps and for how long, and what other players' details it
  shows the parent; whether adult profiles sharing an email is acceptable (anyone with the inbox can
  use any profile).
- **Open points against 06 §3:** one code per profile has to fit the cap of 3 live challenges per
  email and the per-challenge guess budget (N codes would multiply the odds of a guess N-fold), the
  subject line carries a single code for autofill, and the number of codes in the email reveals the
  household's size to anyone with the inbox.

## Layout beyond the phone in portrait (after M7, 2026-12-02)
Committed, before any further **major** layout decision (owner, 2026-12-02): new screens follow the
existing patterns (the centred column, 07 §5's thumb-zone rule) until this is done. 07 says desktop
is "a centred column with a larger board" and that landscape "must not break", but nothing has been
looked at: the column caps at 32rem, so the board stays phone-sized on a tablet or monitor, and
07 §5's no-scrolling fit assumes a tall screen, which a phone in landscape (about 375 px tall) isn't.
- **First:** screenshots of every screen (landing, sign-in, game list, new game, lobby, both boards,
  finished, Settings) at phone landscape, tablet portrait and landscape, and desktop, to see what is
  actually wrong before deciding how far to go.
- **Then decide and specify in 07:** from letting the board grow on large screens up to a
  side-by-side landscape layout (board on one side; rack and controls on the other, within thumb
  reach).
- **Accept:** e2e projects for a landscape phone and a tablet beside `webkit-iphone` and `chromium`,
  with the layout checks 07 §5 already makes for portrait.

## Words for 3–4 players (after M7, 2026-12-02)
Committed, low priority: after the child-profile slices (M7), before new game modules. The classic
crossword-tile game takes 2–4 players; `words` takes exactly 2 (the rulesets' `minPlayers`/`maxPlayers`, words §8)
only because the first spec deferred the multi-player rules. The framework already seats up to 8
(`paths` plays 2–8), so this is mostly a module change plus the words board UI.
- **Rules to specify first (words spec):** resignation and timeout with 3–4 seats (the game goes on;
  the leaver's rack returns to the bag and is re-shuffled, and they rank last among those still
  seated when they left — an amendment to words §3.4 and §5–§6); going out collects every
  remaining opponent's rack; the scoreless streak counted in rounds of the seats still playing;
  ranks 1st–4th with ties, through the framework's existing ranking (02).
- **Rulesets:** `maxPlayers: 4` in both MVP rulesets (100 tiles ≥ 4 × 7, the ruleset check in words §8).
- **UI:** three or four scores in the board's header within the thumb-zone layout (07 §5), whose
  turn it is, and the finished screen's ranking.
- **Product note:** an asynchronous 4-player round waits on three people, so a game runs much longer
  than a 2-player one with the same turn timeout; the new-game flow should say so.
- **Accept:** the generic test kit with 3 and 4 seats; engine tests for each departure case and
  the final scoring; a Playwright 3-player game to the end.

## M8 — AI players and MCP
- AI accounts (02 §9.2): create/rename/delete in Settings (daily limit, rename budget), tokens for
  them (`read` + `play` only, refused while the owner isn't onboarded), seating by the owner at
  creation, "<owner>'s AI" labels and badges everywhere, the hidden-information seating rule, no
  auto-start and invitations instead of auto-joins when AI is involved, owner-equivalence for
  blocks, limits.
- `@your-move/mcp` (02 §9.4): the local stdio MCP server over `@your-move/api-client`, with the
  untrusted-data wrapping of whole views and records, tool-description warnings (08 T28), token from
  a 0600 file or keychain, `https` only (except localhost), and refusal of tokens beyond `read` +
  `play`; published, with install instructions naming the registry explicitly.
- A short guide: connecting your own agent as an assistant or an opponent.
- TODO (alpha A18 review S-5): the join lookup's `players[].aiOwnerName` (05 §Join links), left
  out while no AI account exists, so a link shows "<owner>'s AI" like every other place.
- **Accept:** **scripted** MCP-client tests in CI (no language model): the owner plays a complete
  `words` game against one of their own AI accounts, and a complete `paths` game with two of their
  own AI accounts, each AI seat driven through the MCP server; an AI account can't be invited,
  picked, link-joined or create a game; a game with a child refuses AI seats with
  `400 CHILD_RESTRICTED` `agents` (06 §9.7 rule 2, deferred from alpha A36); a human seat with `aiAssistance: "off"` refuses MCP
  submits; the MCP server refuses `admin` tokens and tokens with `games:create` or `join`;
  prompt-injection fixtures in display names, `describe` text and view fields reach the agent only
  inside the untrusted-data delimiters. Agents driven by a language model playing real games is a
  manual exploratory check the maintainers run from then on, not a CI gate.

## Later (ideas, not committed)

### Candidate game modules
Traditional games are public domain, so we can use their names; for trademarked games we use only
the generic mechanics, under our own name.

| Game | Players | Why it's a good fit | Framework features it exercises |
|---|---|---|---|
| **Go** (9×9 / 13×13 / 19×19) | 2 | Classic, deep, ideal for async play; small boards suit beginners and kids | Perfect information; pass-pass ending followed by a **dead-stone agreement phase** (`toAct` = both seats); superko check needs history; area scoring |
| Five in a row (gomoku) | 2 | Uses the Go board; very quick to learn | Smallest possible module, a good second reference |
| Reversi (generic Othello mechanics) | 2 | Simple and familiar | Forced passes |
| Draughts / checkers | 2 | Classic | Multi-jump turns (one action carrying a path) |
| Backgammon | 2 | Async classic with dice | Server dice on every turn (recorded rng); optional doubling cube = a mini agreement phase |
| Mancala family (oware, kalah) | 2 | Tiny rules, good for kids | Very small module |
| Nine men's morris | 2 | Traditional | Phase changes (placing → moving → flying) |
| Dots and boxes | 2–4 | Kids, pen-and-paper classic | Extra turns (same seat acts again) |
| Ludo / pachisi family | 2–4 | Kids, dice | Dice + capture; N players |
| Hearts, spades, euchre, cribbage | 3–4 (2 for cribbage) | Card-table classics for adults | Hidden hands; **simultaneous card passing**; teams; trick-taking |
| Yacht (generic Yahtzee-style dice) | 1–8 | Dice and scorecards; can be played side by side | Rerolls inside one turn |
| Battleships (generic) | 2 | Kids | **Simultaneous hidden setup** |
| Hex | 2 | Elegant, has no draws | Swap rule (pie rule) |
| Pairs (the memory game) | 2–6 | Kids, families; tiny rules | A layout no seat sees until it's turned; two actions per turn (specified: games/pairs.md, proposed in §Pairs game) |
| Grid race (generic Bananagrams-style mechanics, working name) | 2–8 | Fast word game for groups, reuses the words dictionaries | Every seat acting in the same round (see below) |
| Liar's dice | 2–6 | Bluffing, quick rounds, works well async | Hidden dice per seat; bids as turns |
| Crazy eights (the traditional ancestor of Uno-style games) | 2–6 | Kids and families | Hidden hands, draw pile |
| Ultimate tic-tac-toe | 2 | Tiny rules, surprisingly deep | Smallest-module candidate |
| Ghost, bulls and cows (word games) | 2–6 | Reuse the dictionaries | Secret word held in state |

Go is the strongest next candidate: it's widely loved, has no IP issues, and its scoring agreement
phase is a good test of multi-seat `toAct`.

#### Pairs: keeping the memory in an async game (idea, 2026-11-28)
Now specified in games/pairs.md and proposed in §Pairs game; this note is the design it started
from. The spec settled two points otherwise: records name **no** card, not even its position
(Q31), because positions let the history solve a late game; and a move limit of `4 · pairs²` moves
ends every game, so its length follows from the rules (02 §6.4).

Played asynchronously, the memory game loses its point if the history shows every card turned:
anyone could scroll back. A design that keeps it:
- A turn would be two actions: turn a first card, then, having seen it, a second. A match stays face
  up and the same seat goes again; otherwise the turn passes.
- Records would name only the positions turned. Whether they matched, and the faces, depend on the
  hidden layout, so they reach players through `view` (02 §2.1 rule 5), never history.
- The view would show matched pairs, the cards turned so far this turn and, until the next seat
  turns its first card, the previous turn's unmatched pair. After that those faces are gone from
  every view, so remembering them is the game. A seat that resigns or times out mid-turn turns its
  first card back down. With 3 or more seats only the next seat is sure to see a pair; the others see
  it only if they look before that seat's first flip (accepted).
- Screenshots defeat this; that's accepted for a family game.

#### Grid race: a real-time word race made turn-based (idea, 2026-11-28)
The generic mechanics of Bananagrams-style games (lineage only; our names below): each player builds
their own crossword grid from their own tiles, everyone at once; a player who has used all their
tiles calls for more and **every** player draws one; a player may swap one tile for three; the first
to use all their tiles once the pool is too small for everyone to draw wins. Real time doesn't fit
an async platform, so it would be played in **rounds where every seat acts** (02 §2.3, `toAct` =
all playing seats, so their clocks start together and give the round a common deadline):
- Each seat's grid and tiles would be hidden from the others (state, not view) until the game ends.
- In a round each seat submits one action, in any order: rearrange or add to its grid, **call** (all
  tiles used), **swap** one tile for three, or pass. `validate` checks a call's grid against the
  game's dictionary (resources reach only `validate` and `preview`, 02 §2.1 rule 6), so only a
  valid grid can call. A seat leaves `toAct` once it has acted.
- When every seat has acted the round ends and its calls apply in action order: each one makes every
  seat draw a tile. The first call the pool can't serve ends the game and its caller wins; the rest
  are ranked by tiles left over. (Open: whether action order or seat order is the fairer tiebreak,
  how ties in tiles left break, whether a swap needs 3 tiles in the pool, and that seats out of the
  game don't draw.)
- **Framework gap:** an overdue seat times out of the game (02 §4: `onTimeout`, `timed_out`), which
  is too harsh for a missed round. This game would need the module to choose a softer outcome, such
  as the seat passing that round and staying in, which is a change to 02 §4 to design with turn
  timeouts (M4). It would follow them.

### Other
- Our own rulesets: different board shapes/sizes, tile distribution tweaks, new premium types,
  power-ups, timed "blitz" games, daily shared-rack puzzle.
- More dictionaries (permissively licensed English lists, other languages with their own rulesets'
  tile sets), and possibly per-game custom house-rule word lists.
- In-game chat (with block/report), play vs. bot, word definitions (needs a
  permissively licensed dictionary source), stats, rematch button, spectators.

### Older siblings in a household (idea, 2026-12-02)
Not designed. A household is one adult and the child profiles they manage, and links join adults
(06 §9), so a teenager with an account of their own (at least `MIN_AGE`, under `ADULT_AGE`) can't
play with a younger sibling's child profile. If families ask for it, a design would need the
managing adult to vouch for the teenager's account without making them a manager, and a legal
check of what a minor's account may see of a younger child.

### Quick messages (idea, 2026-12-02)
Not committed. Short in-game messages with no free text: a fixed list of emoji and predefined
phrases ("Nice move!", "Good game", "I had to look that one up", "Good luck!", "Well played"), the
model some children's platforms use for safe chat. Proposed rules, so it stays compatible with the
frameworks the child-profile defaults target (Q20):
- The lists are fixed in code, reviewed like any UI string and translatable. No user-entered text,
  custom stickers or free-form emoji sequences. Phrases are positive and about the game: none asks
  a personal question, invites contact off the service ("add me", "where do you live") or
  pressures or shames ("hurry up", "too slow", "cheater").
- A message exists only inside a game and goes only to that game's players: no threads, and no
  messages outside a shared game.
- Stored as phrase id, sender seat, game and time, never text; deleted with the game and on
  account or profile deletion (04 §Account deletion).
- Limits: about one per move per sender, a cap per hour (about 20), never the same phrase twice in
  a row. The recipient can mute a game's messages, and blocks apply.
- No rewards, streaks or notifications that encourage sending, and no analytics on their use.
- Child profiles (06 §9): off by default; the managing adult turns it on per child and sees the
  messages in the adult's view (06 §9.9); the child is told plainly that the game's players and
  their adult see what they send. This would be the only form of messaging a child profile could
  ever use (06 §9.7 rule 8).
- Anything beyond it (free text, messages outside a shared game, reactions on profiles) needs the
  legal position re-checked first: Australia's exclusion of online games from its social-media
  age rules turns on the service's primary purpose.

## First Workers deployment

Two environments on one Cloudflare account, which stays on the **Workers Free plan** (owner,
2026-12-16): the aim is to see how far it goes.

**Tooling** (built, 2026-12): `pnpm cf:deploy`, `pnpm cf:migrate`, `pnpm cf:smoke` and
`pnpm cf:config` (09 §3), the CI jobs `build:deployer`, `rehearse:deploy`, `deploy:beta` and
`deploy:production` (09 §6, 11 §9 stage 7), and the operator's walk-through (docs/deploy.md "Cloudflare Workers").
**beta** is deployed by hand once, then follows `main` (`DEPLOY_BETA`, set last: after that deploy
and the look at Workers Logs; the deploy token's reach is accepted, findings.md F-29); **production** is deployed by hand from `v*` tags and isn't provisioned yet:
the live instance stays on Docker (Q6), and moving its data is a slice of its own.

**Measure on the beta**, then set the Worker's caps and make the changes that keep it on Free. The
limits, this build's headroom and the order to measure in are in 09 §3 "Free plan limits":

- **CPU** (10 ms a request), the limit most at risk, starting with the first request of a new
  isolate. First measured on 2026-12-16 (P50 0.65 ms, P99 97 ms, 09 §3). Since then (alpha W2) the app is
  built at global scope and the OpenAPI document at build time; measure again after that deploy: the
  P99, the startup time `wrangler deploy` prints, and the first sign-in, move and preview. Check in
  Workers Logs, too, that "the app was rebuilt" appears only after a change of settings, secrets or
  bindings (09 §3).
- **Lazy expiry** of many overdue lobbies in one request, the one thing found to pass 50 D1 queries
  (09 §3): cap it per request on the Worker.
- **The per-run caps** (2 nudges, 1 invite claim, 1 lobby expiry, 3 deletion steps, 8 seats at
  onboarding, 6 lobbies a block) were set when every statement of a batch was counted as a query.
  With a batch as one query there is room to raise them; check whether one expired lobby per run
  keeps up (alpha A17 review S-6), and weigh it against CPU, which may bind first.
- **Cron Triggers**: 5 per account. Running the deletion step in the sweep's run again would need 1
  per environment rather than 2.
- `POST /api/v1/games` with several typed addresses (alpha A17 review S-5) and its invitation push
  (reviews A20-P-1, S-2, P2-1) fit in 50 queries after all: no change needed.
- What Workers Logs really keep of a request (09 §5), and the real startup time
  (`packages/dictionary/README.md`).

**Workers cost model.** Estimate
what the Workers Free plan carries, as games per month, from measurements rather than guesses:

- **Usage per game, from the Docker deployment** (done: `pnpm ops:usage`, docs/deploy.md
  "Measuring usage"). The request log (09 §5) already has one line per
  request; count requests per route over finished games and derive requests per move, per game and
  per player per day (game screens, polling, history, push subscription, sign-in). Add a script
  that reads the logs and prints these, with no new personal data logged. The script derives moves
  and games from route counts alone (the log has no game or user), and says where it cannot.
- **Cost per request, on the Worker build.** On the Worker's request log line, record the D1
  queries and the rows read and written that the request caused (from each D1 result's `meta`),
  and the Durable Object requests. Measure CPU per endpoint under workerd in the contract suite as
  an upper bound, and in production from Cloudflare's analytics once deployed (09 §3 "record
  measured CPU per endpoint").
- **The model.** A short document (an ADR or 09 §3) that multiplies the two against each Free plan
  limit — requests per day, CPU per request, D1 rows read and written per day and storage, Durable
  Object requests and duration, Cron Trigger runs, R2 — and names the limit that binds first and
  the games per month it allows, and what would have to change to allow more. Email (Gmail) and push
  cost nothing on Cloudflare but have their own caps (08 §4); list them too.
