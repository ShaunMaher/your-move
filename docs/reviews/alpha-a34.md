# Alpha A34 review: resolutions

This record covers the review of `alpha-a34-child-pairing`: pairing codes behind the adult gate, `POST /api/v1/auth/pair`, child sessions and their lifetimes, the handover, a child's devices and their sign-out, `logout-all`'s `signOutChildren`, the sweep of expired codes, and the web screens (`/pair`, Use this device, the child notice, child mode; 05, 06 §4, §9.1–§9.9, 07 §1, 08 T33–T36, T39, 09 §3).

It had one full round of the picky review (A34-P, two medium, five low, six nits) and of the security review (A34-S, two low, one info). A34-P-3 and A34-S-2, and A34-P-5 and A34-S-1, are the same findings. The owner's decisions are in open-questions under "Decided in alpha A34's review".

| ID | Outcome | Where |
|---|---|---|
| A34-P-1 | Fixed (spec and code). Redemption is one batch, the same statements for every well-formed code: the session inserted from the code's row while the code is live and the child eligible, then the code's deletion, the handover, the eviction and `child_paired`, each guarded on that session. `takePairingCode` and `pairDevice` are replaced by `redeemPairingCode`. The race test now fails if a session survives a sign-out started after the redemption (Sign out everywhere and `signOutChildren`, both adapters). | `packages/server/src/db/household-repos.ts`, `db/repositories.ts`, `db/pairing-contract.ts`, `household/pair-route.ts`, 06 §9.4, 08 T33 |
| A34-P-2 | Fixed. The ticking countdown is `aria-hidden`; a visually hidden live region says "Works until hh:mm." once and "This code has expired." once. Tested. | `apps/web/src/screens/ChildDevices.tsx`, `text.ts`, 07 §1 |
| A34-P-3 | Fixed with A34-S-2 (spec and code). `/pair`'s confirm step carries the open-mailbox sentence, and 06 §9.4 and 07 §1 quote it. Tested. | `apps/web/src/screens/Pair.tsx`, 06 §9.4, 07 §1 |
| A34-P-4 | Fixed (spec). 07 §1 and 06 §9.1 list `signOutChildren` among what stays with `CHILD_PROFILES` off. | 06 §9.1, 07 §1 |
| A34-P-5 | Fixed with A34-S-1 (spec and code). One notice per adult per redemption: a move between one adult's own children sends a single combined notice. 08 §4.2's sizing and the H bullet are updated; 06 §9.4's "both notices" sentence is replaced. Tested. | `packages/server/src/household/pair-route.ts`, `email/templates.ts`, 06 §9.4, 08 §4.2 |
| A34-P-6 | Fixed. The redemption batch answers the child, its adult's address and the moved-from adult's; `needsOnboarding` is false by the batch's own eligibility guard. No read follows the commit. Tested (the recorded repository calls). | `packages/server/src/db/household-repos.ts`, `household/pair-route.ts` |
| A34-P-7 | Fixed. An account with no name yet reads "This signs you out of this device." Tested. | `apps/web/src/screens/Pair.tsx`, 07 §1 |
| A34-P-8 | Fixed. Devices show a short label from the user agent ("Safari on iPhone"), also in the Sign out button's name, from a small local function with no new dependency. Tested. | `apps/web/src/device-label.ts`, `screens/ChildDevices.tsx`, 06 §9.9, 07 §1 |
| A34-P-9 | Fixed (spec). 06 §9.2, 05 §Households and the OpenAPI descriptions say a `stepUpCode` sent inside the window or the 15 minutes is neither checked nor used up. | 05, 06 §9.2, `packages/shared/src/household.ts` |
| A34-P-10 | Kept, documented. `GET /api/v1/config` has no `PUBLIC_URL`, so the fallback stays the page's origin; 07 §1 says so. | 07 §1, `apps/web/src/screens/ChildDevices.tsx`, open-questions |
| A34-P-11 | Fixed. The stand-in is "your grown-up" mid-sentence; the pairing notice shows with that wording when the account can't be read back, and the app starts over after Start playing. Tested. | `apps/web/src/child-mode.ts`, `screens/Pair.tsx`, `App.tsx`, `screens/Settings.tsx` |
| A34-P-12 | Fixed. `ADULT_LIFETIME` is `PERSON_LIFETIME`; the setting-off test seeds child sessions with the child lifetime. | `packages/server/src/auth/session.ts`, `apps/node/src/pairing.test.ts` |
| A34-P-13 | Fixed. Sign in a device is hidden while the child's consent needs renewing (the consent screen comes first). Tested. | `apps/web/src/screens/Household.tsx`, 07 §1 |
| A34-S-1 | Fixed: see A34-P-5. | |
| A34-S-2 | Fixed: see A34-P-3. | |
| A34-S-3 | Fixed (spec and code). `DELETE …/children/:id/devices` also deletes the child's live pairing code, in the same batch. Contract- and HTTP-tested. | `packages/server/src/db/household-repos.ts`, 05, 06 §9.9, `packages/shared/src/household.ts` |
