# Alpha chores 13 review: resolutions

This record covers the review of `alpha-chores-13`: the `test` CI job's timeout goes from 40 to 55 minutes, because the runner stopped it at 40 minutes twice while it ran beside the eight `test:games` shards. Only `.gitlab-ci.yml` and `docs/deploy.md` change.

It had one round of the picky review (C13-P) and of the security review (C13-S, no findings). The owner signed off.

| ID | Outcome | Where |
|---|---|---|
| C13-P-1 | Fixed. 55 minutes is marked provisional, with its basis (no contended run has completed; about 2.3 times the uncontended 1,454 s), to be set from the first contended run that finishes. | `.gitlab-ci.yml`, `docs/deploy.md` |
| C13-P-2, C13-P-4 | Fixed. Each pipeline's figure is stated plainly: 82926 completed in 1,951 s, 82932's first try was stopped and its retry took 1,454 s, and 82946 was stopped. | `.gitlab-ci.yml`, `docs/deploy.md` |
| C13-P-3 | Fixed. The note that the runner's enforcement was looser than the setting is replaced: it does enforce it. | `.gitlab-ci.yml` |
| C13-P-5 | Fixed. The SSE4.2 sentence starts its own line, and the short tmpfs line is rejoined. | `docs/deploy.md` |
