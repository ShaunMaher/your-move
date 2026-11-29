# Alpha chores 14 review: resolutions

This record covers the review of `alpha-chores-14`: the test kit's own tests that play several kit runs get a named 30 s timeout, because two of them took 5.3 and 6.9 s on the shared CI runner (pipeline 82946), past Vitest's 5 s default. Only `packages/testkit/src/kit.test.ts` changes.

It had one round of the picky review (C14-P) and of the security review (C14-S, no findings). The owner signed off.

| ID | Outcome | Where |
|---|---|---|
| C14-P-1 | Fixed. The timeout is a named constant on the two `describe` groups that hold the slow tests, as the game kit tests do, not file-wide. | `packages/testkit/src/kit.test.ts` |
| C14-P-2 | Fixed. The comment names the two slow tests and says the runner was under load, without naming a cause. | `kit.test.ts` |
| C14-P-3, C14-P-4 | No change. No other testkit file is at the same risk on the evidence so far; no doc changes. | — |
