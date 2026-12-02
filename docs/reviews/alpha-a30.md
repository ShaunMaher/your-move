# Alpha A30 review: resolutions

This record covers `alpha-a30-child-spec`: the child-profiles specification (06 §9), spec only.
It covers the `CHILD_PROFILES` operator setting, adult confirmation and consent, child profiles
managed by one adult, adult-made pairing codes, households and household links, the rules for
games with a child, the adult's view, threats T33–T40, and the legal points left open as Q20's
sub-items. The implementation slices are A32–A38 (10).

It had two rounds of the picky review (A30-P, A30-P2) and two of the security review (A30-S,
A30-S2); the coordinator checked the final fix pass. The owner
decided P-3, P-4, P-13, P-14, P-15, P-27, S-1, S-6, S-7 and S-9; the coder resolved the rest. In round 2 the owner decided S2-1 to S2-8 and the approach to
P2-1, P2-5, P2-6, P2-7 and P2-8.
Findings that overlap were resolved once: P-1 with S-4, P-2 with S-3, P-6 with S-8, P-11 with S-2,
P-14 with S-15, and P-23 with S-7.

| ID | Outcome | Where |
|---|---|---|
| A30-P-1 | Fixed with A30-S-4. A decline makes the request `inert` and keeps it until expiry, so the requester's list, withdrawal, live count and repeats don't change. | 06 §9.6, 04 `household_requests`, 05 §Households |
| A30-P-2 | Fixed with A30-S-3. Requests are keyed by what was typed or picked (partial unique indexes). A typed address whose person already has a request or link gets its own `inert` row. Tests named in T37. | 06 §9.6, 04, 08 T37 |
| A30-P-3 | Fixed (owner). Every adult the creator picks into a game with a child must be the creator's past opponent, linked with the creator's household, or a picked child's managing adult. The y1/y2 case is in T37's tests. | 06 §9.7 rule 1, 05 §Games, 08 T37 |
| A30-P-4 | Fixed (owner). A verified household code opens a 10-minute household step-up window on its session; the three-children setup is worked through against the limits. | 06 §9.2, 04 `sessions`, 08 T34 |
| A30-P-5 | Fixed. Consent renewal: `consentRequired`, `403 CONSENT_REQUIRED` on the **adult** routes for that child, `consent: true` on `PATCH`; built in A33. | 06 §9.2, 05, 10 A33 |
| A30-P-6 | Fixed with A30-S-8. Only **adult** routes need full onboarding; rename and turning notifications on need onboarding; reading and restricting are open. | 06 §9.2, 05 §Households |
| A30-P-7 | Fixed. `managesChildren` on `/me` and a reduced Household (list, games, take out, delete) while the setting is off. | 06 §9.1, 05, 07 §1 |
| A30-P-8 | Fixed. The games view gives players as the child sees them, `userId` included; `expectedVersion` dropped for the server's retry; a lobby the child created is cancelled. | 06 §9.9, 05 §Households |
| A30-P-9 | Fixed. The household list gives an adult their linked adults too, pickable without a past-opponent pair only together with a child. | 06 §9.6, 05, 07 §1 |
| A30-P-10 | Fixed. For two children, the lobby's creator counts as the blocker; when neither created it, the later-seated child is declined. | 06 §9.7 rule 5 |
| A30-P-11 | Fixed with A30-S-2. Unblocking for a child, or by an adult who manages one, is an **adult** action with the household step-up; it is refused while the setting is off; T34 lists it. | 06 §9.2, §6.10, 05 §Blocks, 08 T34 |
| A30-P-12 | Fixed. The Child column denies `POST /api/v1/games` and `…/rematch` to children until A36 opens them. | 10 A32, A36 |
| A30-P-13 | Fixed (owner). A33 builds account deletion's game steps for child profiles. While the setting is off, a child's games wait at its turn; the adult can take the child out or delete the profile. | 06 §9.1, §9.11, 04 §Account deletion, 10 A33 |
| A30-P-14 | Fixed (owner) with A30-S-15. Per-link, per-child consent (`household_link_children`) replaces the child-level setting, and Q20f's default is no child on any link. | 06 §9.6, 04, 05, 07, open-questions Q20 |
| A30-P-15 | Fixed (owner). 04 invariant 4 covers the managing adult's public summary. A36 updates the project's hard rule to match. | 04 invariant 4, 10 A36 |
| A30-P-16 | Fixed. The pairing instruction points to the installed app; the address is kept only as a fallback. | 07 §1 |
| A30-P-17 | Fixed. The email and step-up statements now name the emails sent and the window residuals. | 06 §9.2, §9.10 |
| A30-P-18 | Fixed. Who can be picked is stated: adults as past opponents are, and children that aren't suspended, being deleted or paused. The household list uses the same rule. | 06 §9.6, 05 |
| A30-P-19 | Fixed. The sweep's claim pass and the block re-check at a claim, a block making requests `inert`, requests to a linked person, crossing requests, after approval, and expired keys replaced at sending. | 06 §9.6, 04, 03 §8 |
| A30-P-20 | Fixed. The accept and Start writes are guarded on every pair's still being allowed (`409 STALE_GAME`). | 06 §9.7 rule 4, 05 `…/accept` |
| A30-P-21 | Fixed. One eligibility rule for redeeming and picking; the answer carries `needsOnboarding`. | 06 §9.4, 05 `/auth/pair` |
| A30-P-22 | Fixed. `403 STEP_UP_REQUIRED` for a missing code outside the window; `400 INVALID_CODE` for a wrong one. | 06 §9.2, 05 |
| A30-P-23 | Fixed with A30-S-7. Rule 8 names display names as the one free text a child reads. | 06 §9.7 rule 8 |
| A30-P-24 | Fixed. The new-game flow handles an upload chosen before a child is picked, and hides uploads from a child. | 07 §1 |
| A30-P-25 | Fixed. Each item has a slice: the privacy placeholder (A33), the under-age message (A32), the step-up route (A33), the sweeps (A34, A35), and each slice tests the setting-off case for its routes. | 10 A32–A36 |
| A30-P-26 | Fixed. The privacy page doesn't mention inactive-profile deletion until it is built. Q20j's default says deletion is how further collection is refused. | 06 §9.11, 08 §5, open-questions Q20j |
| A30-P-27 | Recorded (owner) as a known limit and a later idea. | 06 §9, 10 §Later |
| A30-P-28 | Fixed. A child's suspension follows its adult's (derived), and an admin's own suspension of a child stays. Eviction is a complete revocation. | 06 §9.4, §9.11, 04 `users` |
| A30-P-29 | Fixed. The guessing bound is stated as live codes, which never exceed child profiles. | 06 §9.4 |
| A30-P-30 | Fixed. `ADULT_AGE_FLOOR` is a constant tied to Q20a, checked only with the setting on. | 06 §9.2, 09 §1 |
| A30-P-31 | Fixed. The routes kept while the setting is off are named. | 06 §9.1 |
| A30-P-32 | Fixed. The glossary lists the new purposes and the window. | README |
| A30-P-33 | Fixed. The A30 row says A31 is a separate slice. | 10 |
| A30-P-34 | Fixed. Household routes take `stepUpCode`. | 05 §Households |
| A30-P-35 | Fixed. A child may always remove a push subscription. Precedence: unknown keys `400` before `CHILD_NOT_ALLOWED`; `CHILD_RESTRICTED` gives the first detail in order; a token's email invitee and child are both `403 NOT_ALLOWED`. | 05 |
| A30-P-36 | Fixed. | 07 §1 |
| A30-P-37 | Fixed. | 07 §1 |
| A30-P-38 | Fixed. | 07 §1 |
| A30-S-1 | Fixed (owner). Every rule of a game with a child holds whatever the setting; the setting removes entry points only; no pushes to a child while it is off. Tests are in T35 and A36. | 06 §9.1, 02 §4, 03 §7, 04 invariant 8, 08 T35 |
| A30-S-2 | Fixed with A30-P-11, with the `household_unblock` event. | 06 §9.2, §9.11, 05, 08 T34 |
| A30-S-3 | Fixed with A30-P-2. | 06 §9.6, 04, 08 T37 |
| A30-S-4 | Fixed with A30-P-1. The target's account deletion also makes requests `inert` (`ON DELETE SET NULL`). | 06 §9.6, §9.11, 04 |
| A30-S-5 | Fixed. The turn-nudge and invitation emails of a game with a child name no player and carry no `describe` text; T40's tests render every template. | 03 §7, 06 §6.2, §9.10, 08 T40 |
| A30-S-6 | Accepted risk (owner), F-28. §9.9 and T40 no longer claim the adult learns nothing hidden. | 06 §9.9, 08 T40, `docs/security/findings.md` |
| A30-S-7 | Fixed (owner). The manifest's `freeText: false` is checked by `games:verify` where it can, and only declared game types can seat a child. | 02 §4, §7.2, 06 §9.7, 08 T40 |
| A30-S-8 | Fixed with A30-P-6. | 06 §9.2, 05 |
| A30-S-9 | Fixed (owner). The redemption notice email names no child and counts under the OTP caps. Sign out everywhere offers the children's devices. The adult is emailed when a child profile is deleted. | 06 §4, §9.3, §9.4, §9.9, 05 |
| A30-S-10 | Fixed. Pickability is checked first, and the token refusal and `CHILD_RESTRICTED` come only after. | 06 §9.7 rule 2, 05 §Games |
| A30-S-11 | Fixed. A rematch with a child never auto-joins and has no auto-join push. | 05 rematch, 03 §7, 06 §9.7 rule 3 |
| A30-S-12 | Fixed. The caps are guarded inserts, the link insert is guarded on blocks, a claim re-checks blocks, eligibility at redemption is stated, and suspension deletes live codes. | 06 §9.3, §9.4, §9.6, §9.11 |
| A30-S-13 | Fixed. New events cover pairing codes, link access and unblocks, and `child_device_signed_out` is written by Sign out everywhere. The games view follows the child's own visibility. | 06 §9.11, 04 `auth_events`, 05 |
| A30-S-14 | Fixed. Requests across a block don't count toward the target's inbound cap. | 06 §9.6, 08 §4 |
| A30-S-15 | Fixed with A30-P-14. A new link lets no child through, whatever Q20f decides. | 06 §9.6, open-questions Q20f |
| A30-S-16 | Fixed. The adult of a child whose session a redemption ends is emailed. T39 gains the residual and its tests. | 06 §9.4, 08 T39 |
| A30-P-2 (round 2, partial) | Completed with A30-P2-3: a pick after a typed request to the same person is its own `inert` row. | 06 §9.6 |
| A30-P-10 (round 2, partial) | Completed with A30-P2-5. | 06 §9.7 rule 5 |
| A30-P-20 (round 2, partial) | Completed with A30-P2-4 and A30-P2-8. | 05 `…/start`, 03 §5.2 |
| A30-P-25 (round 2, partial) | Completed with A30-P2-7. | 10 A32–A36 |
| A30-P-28 (round 2, partial) | Completed with A30-P2-6. | 05 §Admin API, 06 §9.11, 10 A33 |
| A30-P2-1 | Fixed. `received` carries `fromUserId` for the request's Block. | 05 §Households, 10 A35 |
| A30-P2-2 | Fixed. A `PATCH` takes the strictest gate among the fields it sends, listed per field in 06 and in each row. | 06 §9.2, 05 §Households |
| A30-P2-3 | Fixed. A pick after a typed request to the same person gets an `inert` row; a linked adult may be picked by `userId` as a no-op. | 06 §9.6, 05 |
| A30-P2-4 | Fixed. The Start row has the allowed() re-check, the household guard and `409 STALE_GAME`. | 05 `…/start` |
| A30-P2-5 | Fixed. Lobbies have no seat index yet, so the tie-break is joining order, as 02 §4 step 1 orders a block, then the greater `user_id`. | 06 §9.7 rule 5 |
| A30-P2-6 | Fixed. The admin suspend and unsuspend rows say what they do to children; the suspension effects come with those routes (M3), not A33. | 05 §Admin API, 06 §9.11, 10 A33 |
| A30-P2-7 | Fixed. `kind` and `adultName` are in A32; the reduced Household grows with A33, A34 and A36; A35 owns the household blocks routes and the unblock gate. | 10 A32–A36 |
| A30-P2-8 | Fixed. The household guard is a named predicate in 03 §5.2 beside the block guard. | 03 §5.2, 06 §9.7 rule 4 |
| A30-S2-1 | Fixed (owner). Only `enum`, `const` or a probed closed set pass; unmarked arrays of closed strings fail; composed values are the author's promise. The operator's `childProfiles: true` in the instance config remembers the declaration, so an upgrade that drops it fails `games:verify`. Running games finish under their pinned rules version (02 §7.4). | 02 §7.2, §7.3, 04 invariant 8, 05 catalog, 08 T40 |
| A30-S2-2 | Fixed (owner). Three-step check order; T37's residual reworded. | 06 §9.7 rule 1, 05 §Games, 08 T37 |
| A30-S2-3 | Fixed (owner). Without the step-up a request only deletes rows; inserts are guarded on the link; approval clears rows left for the pair. | 06 §9.6, 04, 05, 08 T34, T37 |
| A30-S2-4 | Fixed (owner). Every id is resolved against the viewer's household before any gate. | 06 §9.2, 05 §Households, 08 T34 |
| A30-S2-5 | Fixed (owner). `signOutChildren` and suspension delete live pairing codes; the reduced Household keeps devices and sign-out. | 06 §4, §9.1, 05, 07, 08 T34, T35 |
| A30-S2-6 | Fixed (owner). The notices have their own instance-wide day cap; the "announced by email" wording now says it holds while that cap allows. | 08 §4, §4.2, 09 §1, 06 §9.4, §9.9, F-28 |
| A30-S2-7 | Fixed (owner). Consent renewal is an **adult** action. | 06 §9.2, 05 |
| A30-S2-8 | Fixed (owner). The templates and the code field say the code allows household changes on that device for 10 minutes; T34 has the case. | 06 §9.2, 07 §1, 08 T34 |
