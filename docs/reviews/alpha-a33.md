# Alpha A33 review: resolutions

This record covers the review of `alpha-a33-child-manage`: managing child profiles behind `CHILD_PROFILES` (the Household routes, the adult step-up and its 10-minute window, consent and its renewal, the child caps, deleting a child and deleting an adult's children first, the Settings › Household screen; 04 §Account deletion, 05, 06 §7, §9, 09 §1, §3).

It had one full round of the picky review (A33-P, one high, four medium, seven low, six nits) and of the security review (A33-S, one medium, two low, three info). A33-P-1 and A33-S-1, A33-P-3 and A33-S-2, A33-P-6 and A33-S-6, and A33-P-7 and A33-S-5 are the same findings. The owner's decisions are in open-questions under "Decided in alpha A33's review".

| ID | Outcome | Where |
|---|---|---|
| A33-P-1 | Fixed with A33-S-1. An account whose deletion has started is treated like a suspended one: verifying a sign-in code answers `400 INVALID_CODE` and writes `otp_failed`, a surviving session is no session (`401`), and the child insert is guarded on the adult being a human not suspended or being deleted. The adult is marked before their children are read. Tested: sign-in after a pending `DELETE /me`, a raced session, the insert guard. | `packages/server/src/auth/routes.ts`, `auth/session.ts`, `db/household-repos.ts`, `household/deletion.ts`, 04 §Account deletion, 06 §4, open-questions |
| A33-P-2 | Fixed (spec and code). Deletion is counted in steps (one game's departure, or one account's finishing batch). The Worker's requests do step 1 only, and the sweep does the rest in a Cron Trigger invocation of its own, at most 3 steps (49 statements counted by 09 §3's rule). Node takes 50 steps a request and 100 a run. The comments match. | `apps/worker/src/runtime.ts`, `scheduled.ts`, `wrangler.example.toml`, `packages/server/src/sweep/sweep.ts`, 03 §8, 09 §3 |
| A33-P-3 | Fixed with A33-S-2, with no migration. Within a run, a game whose step failed or kept losing races is passed over, and the run goes on with the other games and accounts. An account waiting more than a day raises `account_deletion_stalled` once a UTC day. Tested with a game whose step always throws. | `packages/server/src/games/departure.ts`, `household/deletion.ts`, `db/household-repos.ts`, 04, 09 §3, `docs/deploy.md` |
| A33-P-4 | Fixed. New tests cover a race lost on every attempt (the child is kept and the sweep finishes it), `leaveGames`'s departures and the seat guard on D1 through the contract, the sweep re-marking a child left unmarked before deleting the adult, a reused code, and PATCH validation. | `apps/node/src/household.test.ts`, `packages/server/src/db/household-contract.ts` |
| A33-P-5 | Fixed (spec). The stricter reading applies: a re-prompted adult fails the onboarded gate (`403 ONBOARDING_REQUIRED`), as with the A21 gates. 05 and 06 §9.2 say so, and the decision is recorded. | 05, 06 §9.2, open-questions |
| A33-P-6 | Fixed with A33-S-6. A child's finishing batch is guarded on the child holding no seat that step 2 takes it out of (a lobby invited or joined, or a game it is playing, of an installed version). Otherwise the batch does nothing and the sweep retries. Contract-tested. | `packages/server/src/db/queries/departures.ts`, `db/household-repos.ts` |
| A33-P-7 | Fixed with A33-S-5. The household notice cap counts in the startup email sum whatever the setting (1,700 by default). The tunnel compose passes `LIMIT_HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY` through. | `packages/server/src/auth/limits.ts`, `config/parse.ts`, `apps/node/docker-compose.tunnel.yml`, 08 §4.2, 09 §1, `docs/deploy.md` |
| A33-P-8 | Fixed. The deletion's resigns and declines are recorded `via "system"`, and 04's `via` row includes them. Tested. | `packages/server/src/games/lifecycle.ts`, 04 |
| A33-P-9 | Fixed. The code field and its problem text take per-instance ids, and focus moves to the page heading after a renewal. Tested. | `apps/web/src/screens/Household.tsx`, `Household.test.tsx` |
| A33-P-10 | Fixed. `renameChild` answers renamed, limited or missing, and a child gone or being deleted is `404`. Contract-tested. | `packages/server/src/db/household-repos.ts`, `household/routes.ts` |
| A33-P-11 | Fixed. The consent text says the profile's games are resigned or left and its household links go with it. | `apps/web/src/household-consent.ts` |
| A33-P-12 | Fixed. The three questions and this review's decisions are recorded. No e2e for Household in A33: A34's Playwright check creates the child through the screen. | open-questions |
| A33-P-13 | Fixed (spec). 04 and 06 §7 say the confirmation can come before the sweep finishes, the account being unusable from the request on. | 04, 06 §7 |
| A33-P-14 | Fixed. Both comments now match the code. | `packages/server/src/household/routes.ts` |
| A33-P-15 | Fixed. `STEP_UP_REQUIRED` reads "This needs a code from your email." | `packages/server/src/http/api-error.ts` |
| A33-P-16 | Fixed. Only the name forms show the bad-name message for a `400`; the others say something went wrong. Tested. | `apps/web/src/screens/Household.tsx` |
| A33-P-17 | Fixed. The adult checkbox states the age only. | `apps/web/src/household-consent.ts` |
| A33-P-18 | Fixed. The "never markets to children" test also runs with child profiles on. It allows only the section heading and the audience statement the spec requires. | `apps/web/src/screens/Privacy.test.tsx` |
| A33-S-1 | Fixed: see A33-P-1. | |
| A33-S-2 | Fixed: see A33-P-3. | |
| A33-S-3 | Fixed. Nothing claims the adult can see the child's games until A36. The server logs a startup warning while `CHILD_PROFILES` is on and the consent wording is still the placeholder. Tested. | `apps/web/src/household-consent.ts`, `packages/shared/src/household.ts`, `packages/server/src/app.ts` |
| A33-S-4 | Fixed (spec). The `household` code email's action line also names renewing consent, in 06 §7 and §9.2 and in the template. | `packages/server/src/email/templates.ts`, 06 §7, §9.2 |
| A33-S-5 | Fixed: see A33-P-7. | |
| A33-S-6 | Fixed: see A33-P-6. | |
