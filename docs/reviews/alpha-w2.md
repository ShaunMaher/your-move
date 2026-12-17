# W2 review: resolutions

This record covers the review of `alpha-w2-cold-start`: the Worker's app built at global scope, the OpenAPI document generated ahead or on demand, and the rebuild when the configuration changes (09 §3, 03 §10, 05 §Versioning).

It had one round of the picky review (W2-P, three minor, five nits) and of the security review (W2-S, one medium, two low, one info). Both passed with findings. W2-S-1, W2-S-2 and W2-S-4 predate the slice; the owner took them into it.

| ID | Outcome | Where |
|---|---|---|
| W2-P-1 | Fixed. If bindings turn out not to keep their identity, the app is rebuilt once in an isolate and bindings are no longer compared there. The spec says that identity is proven only in local workerd, and which log line to look for. Tested. | `apps/worker/src/startup.ts`, 09 §3, 10 |
| W2-P-2 | Fixed (docs and test). An unexpected failure is kept like any other, since the build does no I/O and would end the same way. | 09 §3, `apps/worker/src/startup.test.ts` |
| W2-P-3 | Fixed with W2-S-3. Only the Worker's entry may import the two modules that don't resolve before a build. | `.dependency-cruiser.mjs` |
| W2-P-4 | Fixed (docs). The figures name their source, and their cause is marked as a hypothesis. | 09 §3 |
| W2-P-5 | Fixed (docs). | `packages/dictionary/README.md` |
| W2-P-6 | Fixed. The held logger has a test of its own. | `apps/worker/src/held-logger.test.ts` |
| W2-P-7 | Fixed. A comment names the test behind the cast. | `apps/worker/src/index.ts` |
| W2-P-8 | Fixed. The comment is reworded. | `apps/worker/src/held-logger.ts` |
| W2-S-1 | Fixed. Requests share a word list only once it is loaded, so a request that ends early doesn't affect later ones; the rule is in the spec. Tested, also in workerd. | `packages/dictionary/src/provider.ts`, 03 §10, `tests/contract/src/early-end.test.ts` |
| W2-S-2 | Fixed. The same for the email provider's access token and for the derived keys and the push signing key; a refused token is dropped only if it is still the one kept. Tested. | `packages/server/src/email/gmail.ts`, `packages/server/src/settled.ts` |
| W2-S-3 | Fixed. One rule keeps workerd's own modules to `apps/worker`, with a gate fixture. | `.dependency-cruiser.mjs`, `scripts/src/bin/gates-prove.ts`, 11 §5 |
| W2-S-4 | Fixed. The message names the variable and the entry's position, at startup on both runtimes and in `pnpm cf:deploy`. Tested. | `packages/server/src/games/resources.ts`, `scripts/src/cloudflare/settings.ts` |
