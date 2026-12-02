# Alpha A31 review: resolutions

This record covers the review of `alpha-a31-landing`: the signed-out landing page, the public `games` list and optional `sourceUrl` in `GET /api/v1/config`, the `SOURCE_URL` setting, the "Fork me" ribbon and the source links in Settings and the game menu (spec 05, 07 §1, 09 §1, 02 §7.2).

It had one round of the picky review (A31-P) and of the security review (A31-S, two low and three info).

| ID | Outcome | Where |
|---|---|---|
| A31-P-1 | Fixed. The `h1` is the configured name; the tagline sits below it as a paragraph; tests assert the configured name. The name is shown once: the `h1` sits in the top bar (owner sign-off). | `apps/web/src/screens/Landing.tsx`, 07 §1 |
| A31-P-2 | Rebutted as a spec departure, wording matched to the privacy page: "is for people aged N and over. Children can play on a parent's or carer's account." | `apps/web/src/screens/Landing.tsx`, 07 §1 |
| A31-P-3 | Fixed. "No ads. No third-party trackers." | `apps/web/src/screens/Landing.tsx`, 07 §1 |
| A31-P-4 | Fixed. A server test with three installed games, one not enabled: only the enabled two, in installation order, with name and description. | `packages/server/src/app.test.ts` |
| A31-P-5 | Fixed. The end-to-end test is renamed to what it checks; the game-menu link is covered by the component tests. | `tests/e2e/src/landing.spec.ts`, `apps/web/src/screens/Game.test.tsx` |
| A31-P-6 | Fixed. Label font reduced; a test measures the longest label (Codeberg) inside the band. | `apps/web/src/styles.css`, `tests/e2e/src/landing.spec.ts` |
| A31-P-7 | Fixed. The landing bar is as tall as the ribbon, so the triangle ends where the bar does; the two `.landing` rules are merged. | `apps/web/src/styles.css` |
| A31-P-8 | Fixed. A test with 14 games proves the button stays in the bottom half at three scroll positions. | `tests/e2e/src/landing.spec.ts` |
| A31-P-9 | Fixed. The line is re-wrapped. | `docs/deploy.md` |
| A31-P-10 | Fixed. The history-state helper moved out of the screen into its own module, with a unit test for non-object states. | `apps/web/src/landing-entry.ts` |
| A31-S-1 | Fixed. `SOURCE_URL` refuses a query, a fragment and more than 2,048 characters; spec and tests updated. | `packages/server/src/config/parse.ts`, 09 §1 |
| A31-S-2 | Fixed (spec). The `/privacy` row now names the one exception to "never through `/`". | 07 §1 |
| A31-S-3 | Recorded. The catalog needs a person's own resources, so one helper would not be small; the difference is stated in 05. | 05 |
| A31-S-4 | Fixed. The build refuses a manifest `name` over 40 or `description` over 200 characters, or with control or bidirectional-override characters. | `scripts/src/games/load.ts`, 02 §7.2 |
| A31-S-5 | Fixed. The client makes a link only of an https `sourceUrl`. | `apps/web/src/source-link.ts` |
