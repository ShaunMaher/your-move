# W1 review: resolutions

This record covers the review of `alpha-w1-workers-deploy`: the deployment commands for Cloudflare Workers and the CI jobs that run them (09 §3, §6, 08 §6, 11 §9, docs/deploy.md "Cloudflare Workers").

It had one full round of the picky review (W1-P, two major, seven minor, one nit) and of the security review (W1-S, five medium, one low, one info). W1-P-1 and W1-S-1 are the same finding. The owner's decision on W1-S-5 is F-29 in `docs/security/findings.md`.

| ID | Outcome | Where |
|---|---|---|
| W1-P-1 | Fixed with W1-S-1. Every deploy, not only the first, checks whose the hostname and the Worker are before the orphan check and the migrations; each refusal has a flag of its own that CI never passes. Tested. | `scripts/src/cloudflare/deploy.ts`, `account.ts`, 09 §3 |
| W1-P-2 | Fixed. The build writes an id made from the Worker and every static file; the deploy recomputes it, and the smoke check looks for it and needs three good rounds in a row. Tested with a build where only the Worker differs. | `scripts/src/cloudflare/build.ts`, `smoke.ts`, 09 §3, §6 |
| W1-P-3 | Fixed. `DICTIONARIES_ENABLED` is compared with the build's own index, and `--dry-run` starts the built Worker on the operator's machine and checks what it answers, which catches a game's settings. Tested. | `scripts/src/cloudflare/settings.ts`, `local.ts`, `deploy.ts` |
| W1-P-4 | Fixed. An email provider that can't send from Workers is refused; the rehearsal uses `gmail`. Tested. | `scripts/src/cloudflare/settings.ts`, `.gitlab-ci.yml` |
| W1-P-5 | Fixed (docs and message). The guide and the smoke check's failure say that a new name can stay unknown for up to half an hour, and what to run then. Tested (the message). | docs/deploy.md, `scripts/src/cloudflare/smoke.ts` |
| W1-P-6 | Fixed (docs). The restore command is complete, and the limits of a rollback include settings an older build doesn't know and GitLab's rule for outdated jobs. | docs/deploy.md |
| W1-P-7 | Fixed. The figures added up from the code are recounted with a game's load as one query; the caps are unchanged. A lobby with a child costs more, which is noted for A35 with A36-S-5. | 09 §3, `apps/worker/src/runtime.ts` |
| W1-P-8 | Fixed. A test runs the beta job's own script for an equal, a moved and an unreadable tip of `main`, and the gates a deploy waits for are derived from the pipeline. | `scripts/src/ci/deploy-jobs.test.ts` |
| W1-P-9 | Fixed. Every secret the settings need must be on the Worker or come with the deploy, checked before the migrations. Tested. | `scripts/src/cloudflare/deploy.ts` |
| W1-P-10 | Fixed. The Gmail guide points to `--secrets-dir`; the token is looked for in the environment only; the smoke check has a time limit rather than a number of rounds; the two formatting slips. | docs/deploy.md, `scripts/src/bin/cloudflare.ts`, `smoke.ts`, 02 §7.3, `.gitlab-ci.yml` |
| W1-S-1 | Fixed with W1-P-1. | as W1-P-1 |
| W1-S-2 | Fixed with W1-S-3. In CI only lines of wrangler's that have a fixed, harmless form are shown; everywhere, values are also taken out as JSON writes them, and so is any email address. The guide's masking advice follows. Tested. | `scripts/src/cloudflare/output.ts`, 08 §6, 09 §3, docs/deploy.md |
| W1-S-3 | Fixed with W1-S-2. | as W1-S-2 |
| W1-S-4 | Fixed. The database's real name must be `D1_DATABASE`, and it must hold the app's tables or none of its own, for `cf:deploy` and `cf:migrate`. Tested. | `scripts/src/cloudflare/deploy.ts`, 02 §7.3, 09 §3 |
| W1-S-5 | Accepted risk (owner, 2026-12-16): F-29 names the token's whole reach, F-8 names this token, and the guide gives the trade-off and the alternatives before it tells how to switch CI deploys on. | `docs/security/findings.md`, 08 §6, 09 §6, docs/deploy.md |
| W1-S-6 | Fixed. `build:deployer` installs without scripts, runs no game code and uses no cache or other job's files; `rehearse:deploy` is a job of its own that keeps no artifact. Tested. | `.gitlab-ci.yml`, `scripts/src/bin/cf-bundle.ts`, 08 §6, 11 §9 |
| W1-S-7 | Fixed, and a check by hand. Traces are off explicitly (tested); the look at the live Worker's logs includes raw paths and comes before `DEPLOY_BETA`. | `apps/worker/wrangler.example.toml`, 09 §5, docs/deploy.md |
