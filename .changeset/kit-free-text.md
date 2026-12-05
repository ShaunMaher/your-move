---
"@your-move/testkit": minor
---

`runKit` checks a manifest's `freeText: false` declaration (02 §7.2), reported under the new
`freeText` property: every string in each engine's option and action schemas must have an `enum`,
a `const` or the SDK's `closedSet` mark (a `pattern` or `maxLength` never counts), an array of
closed strings must carry the mark itself, and each mark is probed: a random value there (or a
random composition of a marked array) must be refused by `resolveOptions` or by `actionSchema` and
`validate` on the engine's own `randomAction`s. A mark nothing reaches fails too. Manifests that
don't declare it are not checked.
