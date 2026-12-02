# Alpha A32 review: resolutions

This record covers the review of `alpha-a32-child-groundwork`: the child-profile groundwork behind `CHILD_PROFILES` (off by default). It covers `CHILD_PROFILES` and `ADULT_AGE`, migration `0004_child_profiles`, the new `GET /api/v1/config` and `GET`/`PATCH /api/v1/me` fields, the route table's Child column, a child's pause and suspension derived from its adult, and the setting-on under-age message (04, 05, 06 §9, 09 §1).

It had one round of the picky review (A32-P, one medium, four low, five nits) and of the security review (A32-S, one low, three info). A32-P-3 and A32-S-1 are the same finding.

| ID | Outcome | Where |
|---|---|---|
| A32-P-1 | Fixed. A child's `ageAttested` is always `true`, and the web app shows a paused child "Ask <adult> to open <APP_NAME>." in place of onboarding, never the age step or the under-age exit; tests on both sides. | `packages/server/src/auth/routes.ts`, `apps/web/src/screens/ChildPaused.tsx`, 05 `GET /api/v1/me` |
| A32-P-2 | Fixed (spec). 09 §1 names the slice that adds each child-profile `LIMIT_*` (A33, A34, A35); none is registered before it is used. | 09 §1 |
| A32-P-3 | Fixed with A32-S-1. A session is refreshed only after the session gate lets the request through; a fake-time test covers the setting off, a suspended adult and the request let through. | `packages/server/src/auth/session.ts`, `require-session.ts`, 06 §4, §9.1 |
| A32-P-4 | Fixed. `household_requests(requester_id)` and `pairing_codes(created_by)` are indexed, in 04 and in migration 0004. | `packages/server/src/db/schema.ts`, `migrations/0004_child_profiles.sql`, 04 |
| A32-P-5 | Fixed. The `created_by` cascade of a pairing code and both ends of a household link are tested on their own, and every branch of the invariant 8 checks has its own case. | `packages/server/src/db/child-contract.ts` |
| A32-P-6 | Fixed in part. Every session route's `403` description names `CHILD_NOT_ALLOWED`. Carrying the Child column on each operation's metadata (an `x-child` marker) goes to the backlog for M3, with `x-scope` enforcement. | `packages/shared/src/*.ts`, `packages/api-client` |
| A32-P-7 | Fixed. The comment says what the match really is, and a unit test covers per-method middleware on the same path and on a wider pattern. | `packages/server/src/auth/child-routes.ts`, `child-routes.test.ts` |
| A32-P-8 | Fixed. With the setting off, `adultAttested` gets exactly the answer of any unknown field; tested. | `packages/server/src/auth/routes.ts` |
| A32-P-9 | Fixed. One reader of stored settings, `notifications` included, serves `GET /api/v1/me` and the push route. | `packages/server/src/accounts/settings.ts` |
| A32-P-10 | Fixed. `MIN_AGE`'s default is one constant; sign-in builds its `Me` the same way as `GET /api/v1/me`. | `packages/server/src/config/parse.ts`, `auth/routes.ts` |
| A32-S-1 | Fixed: see A32-P-3. | |
| A32-S-2 | Fixed in part. A unit test pins `HEAD` as refused for a child. Carrying the Child flag on the route definition goes to the backlog with A32-P-6. | `packages/server/src/auth/child-routes.test.ts` |
| A32-S-3 | No action. The A36 row already holds the accept and Start backstops and the push send-side gating. No slice before it can seat a child. | 10 A36 |
| A32-S-4 | Fixed: see A32-P-2. | 09 §1 |
