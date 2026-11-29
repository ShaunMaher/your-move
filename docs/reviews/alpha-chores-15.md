# Alpha chores 15 review: resolutions

This record covers `alpha-chores-15`: the route-wide secrecy suite's four route-scenario tests (the email-invite claims, the join link and the link game, alpha A17–A19) get the suite's measured 30 s budget, which its full-game tests already had (11 §4). One of them ran past Vitest's 5 s default on the shared CI runner. Test-only; spec v0.9.56.

It had one round of the picky review (C15-P). The owner checked that a 50 ms budget makes the four tests time out, and signed off.

| ID | Outcome | Where |
|---|---|---|
| C15-P-2 | Fixed. The constant's comment records the unloaded and loaded measurements and the margin. | `apps/node/src/games-secrecy.test.ts` |
| C15-P-3 | Fixed. This record. | `docs/reviews/alpha-chores-15.md` |
| C15-P-1 | No change. The constant keeps its name, and its comment says it covers the full games and the scenarios. | — |
