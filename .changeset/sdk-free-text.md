---
"@your-move/sdk": minor
---

Child profiles (02 §7.2, 06 §9.7): `GameManifest` gains the optional `freeText?: false`, the
package author's declaration that no player can put free text in front of another beyond the
game's own vocabulary. Only a game type that declares it, and that the instance config marks
`childProfiles: true`, can seat a child profile. `@your-move/sdk/schema` adds `closedSet(schema)`,
which marks a string (or an array of closed strings) as a closed set the engine keeps closed, and
`CLOSED_SET_KEYWORD`, the JSON Schema keyword it adds (`x-closed-set`).
