# Alpha A28 review: resolutions

This record covers the review of `alpha-a28-feedback`: feedback from inside the app (`POST /api/v1/feedback`, the `feedback` table, the Send feedback screen and its entry points, and the `pnpm ops:feedback` export; spec v0.9.55, 05, 04, 07, 08 T32, 09 §1.2).

It had one round of the picky review (A28-P) and of the security review (A28-S, one medium). The owner read the route's gating and limit order, the key handling and the keyed reporter reference, and signed off.

| ID | Outcome | Where |
|---|---|---|
| A28-P-1, A28-S-1 | Fixed. The reporter reference is keyed with an operator-held secret (HMAC-SHA256, first 12 hex characters); the export refuses to run without a key file that only its owner can read. The M3 admin endpoint must use an operator-held key the same way. | `scripts/src/feedback/key.ts`, `scripts/src/feedback/export.ts`, 08 T32, 09 §1.2, 05, 10 |
| A28-S-2 | Fixed. An instance-wide daily cap, `LIMIT_FEEDBACK_GLOBAL_DAY` (200), with an alert on crossing; counted only for requests the sender's own limits let through. | `packages/server/src/feedback/routes.ts`, 08 §4, 09 |
| A28-S-3 | Fixed. The privacy page and the screen's note describe the user agent accurately, say feedback is kept until the account is deleted and that tracker copies outlive deletion, with operator-neutral wording. | `apps/web/src/screens/Privacy.tsx`, `apps/web/src/screens/Feedback.tsx`, 07, 08 §5 |
| A28-S-4 | Fixed. The export is documented to run on a fresh copy taken just before exporting, never an old backup. | `docs/deploy.md`, 09 §1.2 |
| A28-S-5 | Fixed. The export escapes zero-width joiners outside emoji sequences and long runs of combining marks. | `scripts/src/feedback/export.ts` |
| A28-S-6 | Recorded for M3: a test that bearer tokens of every scope are refused on the route. | 10 |
| A28-P-2 | Fixed. The export warns when a non-empty WAL file sits beside the copy. | `scripts/src/feedback/export.ts` |
| A28-P-3 | Fixed. HTTP tests for the deleted-account and suspended cases. | `packages/server/src/feedback/routes.test.ts`, `apps/node/src/feedback.test.ts` |
| A28-P-4, A28-P-5, A28-P-6 | Fixed. One Back link in the sent state; a shared constant for the screen patterns; the user agent is cut by code point; comments re-wrapped. | `apps/web/src/screens/Feedback.tsx`, `apps/web/src/feedback-entry.ts`, `packages/server/src/feedback/routes.ts` |
