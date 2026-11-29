# Alpha A27 review: resolutions

This record covers the review of `alpha-a27-turn-reminder`: an inline notice at the top of the game list for a person who has a turn waiting and no way of hearing about it, offering notifications, the Home Screen install guide or email reminders, with a per-device dismissal schedule (spec v0.9.53, 07 §4, 06 §4). There is no server change.

It had one round of the picky review (A27-P, no high) and of the security review (A27-S, no high or medium). The owner read the notice, its show conditions and the dismissal record, and signed off.

| ID | Outcome | Where |
|---|---|---|
| A27-P-1 | Fixed. Each "not shown" test waits for the push check to settle and is paired with the same setup that shows the notice; removing any show condition now fails a test. | `apps/web/src/TurnReminder.test.tsx` |
| A27-S-1 | Fixed. Tests assert nothing is sent on render, and a refused `403 ONBOARDING_REQUIRED` is an ordinary error that stores nothing. | `TurnReminder.test.tsx`, 07 §4 |
| A27-P-2, A27-P-3 | Fixed. After a refusal focus goes to the notice's heading; after success to the confirmation itself. | `apps/web/src/TurnReminder.tsx`, 07 §4 |
| A27-P-5 | Fixed. A malformed dismissal record is ignored, and a dismissal time in the future counts as elapsed. | `apps/web/src/turn-reminder.ts` |
| A27-P-8, A27-P-9, A27-P-10 | Fixed. The unused class is gone; the email caveat describes its button; Settings and the notice share their error strings; the 06 §4 sentence is reflowed. | `TurnReminder.tsx`, `setting-problems.ts`, `Settings.tsx`, 06 §4 |
| A27-P-4, A27-P-6, A27-S-2 | Accepted, stated in 07 §4. The notice appears once the device's push check settles; a subscription made with a replaced key counts as on until the launch-time resync replaces it; the schedule is per device, like the A8 offer. | 07 §4 |
| A27-P-7, A27-S-3 | No change. A permission refused before the service worker registers shows no blocked line; the cross-tab sign-in case is the same as Settings' email switch. | — |
