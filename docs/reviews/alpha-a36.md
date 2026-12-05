# Alpha A36 review: resolutions

This record covers the review of `alpha-a36-child-games`: games with a child profile within its own household (06 §9.6–§9.10, 03 §5.2, 04 invariants 4 and 8, 05, 07 §1, 08 T37, T40), the `freeText: false` check (02 §7.2, §7.3), the adult's view of a child's games, and the web flow.

It had one full round of the picky review (A36-P, one high, three medium, three low, two nits) and of the security review (A36-S, two low, three info). A36-P-2 and A36-S-1, A36-P-8 and A36-S-4, and A36-P-9 and A36-S-2 are the same findings. The owner's decision on A36-P-4 is in open-questions under Q20.

| ID | Outcome | Where |
|---|---|---|
| A36-P-1 | Fixed. A child's device is never offered notifications after creating a game. Tested. | `apps/web/src/screens/NewGame.tsx` |
| A36-P-2 | Fixed with A36-S-1. Every accept and Start carries the household guard over every pair of the joined members and the actor; the `focus` narrowing is gone. New race on both adapters: a third player's starting accept against a block between two already joined. | `packages/server/src/games/routes.ts`, `household/allowed.ts`, `games/race-contract.ts` |
| A36-P-3 | Fixed (spec). 05 gives the route's player shape as built: `seat` (number or `null`) and `displayName` (`null` exactly where the child's envelope has it). Additive: the route is new in this unreleased slice. | 05 §Households |
| A36-P-4 | Decided: a block within one household is `403 NOT_ALLOWED` until A35 brings the household blocks routes, and the lobby offers no Block for them. Recorded in open-questions Q20 and the A35 row. Tested. | `packages/server/src/games/block-routes.ts`, `household/allowed.ts`, `apps/web/src/screens/Game.tsx`, `Lobby.tsx`, 05 §Blocks, 10 |
| A36-P-5 | Fixed (spec and code). The A36 row's body and tests match its preamble; M3 lists the token refusal and M8 `CHILD_RESTRICTED` `agents`; `TODO(M3)` and `TODO(M8)` at step 2; the A35 row's full stop. | 10, `packages/server/src/games/create.ts` |
| A36-P-6 | Deferred (spec). The A36 row defers the new-game flow's upload rule: no type that can seat a child takes uploads, and the SDK hook comes with the first that does. | 10 |
| A36-P-7 | Fixed. In a game with a child the seats are the picks and the creator (no seat choice), and step 3's `INVALID_INVITEES` has its own words. Tested. | `apps/web/src/screens/NewGame.tsx` |
| A36-P-8 | Fixed with A36-S-4. Every create or rematch with picks does the same reads, of the same sizes, whatever the ids are: the household read (always three, padded) and the past opponents among the picks. Tested (the recorded repository calls for a child's, an adult's and no one's id). | `packages/server/src/games/create.ts`, `household/read.ts`, `apps/node/src/child-games.test.ts` |
| A36-P-9 | Fixed with A36-S-2. The walk fails closed: `patternProperties`, `dependentSchemas`, `unevaluated*`, `if`/`then`/`else`, `contains`, `additionalItems`, `additionalProperties: true`, any `not` but `{}`, and an unresolved `$ref` are problems. Tested (a loose record with regex keys, a `not`-wrapped custom). `z.record` with enum keys stays refused (over-strict, not a hole). | `packages/testkit/src/free-text.ts` |
| A36-P-10 | Fixed. The Take-out confirmation names the decline before the child's first move; `firstDisallowed` and `disallowedAsBlocks` share one iterator. | `apps/web/src/screens/ChildGames.tsx`, `packages/server/src/household/allowed.ts` |
| A36-S-1 | Fixed with A36-P-2. | as A36-P-2 |
| A36-S-2 | Fixed with A36-P-9. | as A36-P-9 |
| A36-S-3 | Backlog. Composed values (arrays of single-letter objects, unbounded number arrays) stay the author's promise (02 §7.2); a wider mark rule may come later. | — |
| A36-S-4 | Fixed with A36-P-8. | as A36-P-8 |
| A36-S-5 | Backlog for the Workers deployment: measure a block's household lobby settlement against the per-call budget (09 §3). The proof of concept runs on Node. | — |
