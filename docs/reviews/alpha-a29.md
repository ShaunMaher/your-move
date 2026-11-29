# Alpha A29 review: resolutions

This record covers `alpha-a29-thumb-layout`: game screens designed for the hand that holds the phone (07 §5). The game frame's header bar becomes a floating menu button, and its menu gains "Your games" and "New game". The separate turn line goes from every board; the highlighted player carries the turn. The status blocks have a fixed size, so the controls below them never move between taps. The controls are in reach without scrolling at 360×640 and 390×664. Spec v0.9.57.

It had two rounds of the picky review (A29-P) and one of the security review (A29-S), then a final fix pass that the owner checked, with the full gates and e2e on the stacked branch.

| ID | Outcome | Where |
|---|---|---|
| A29-P-1 | Fixed. The words rack is a grid of fixed slots: tiles are at least 40 px at 320 px and 44 px from 360 px, with the return button in the first empty slot; measured in the e2e. | `games/words/src/client`, `tests/e2e/src/thumb-layout.spec.ts` |
| A29-P-2 | Fixed. Status lines wrap anywhere, the line estimate weights capitals, refused words are fitted to the block, and the e2e asserts the longest messages fit their block at 320 px. | `games/*/src/client/text.ts`, `tests/e2e/src/thumb-layout.spec.ts` |
| A29-P-3 | Fixed. The e2e checks the menu button clears the players at 320 px (paths with eight players, words, pairs) and the frame's notice. | `tests/e2e/src/thumb-layout.spec.ts` |
| A29-P-4 | Fixed. Rack tiles keep their slots as tiles are placed; the e2e compares every tile's box. | `games/words/src/client` |
| A29-P-5 | Fixed. 07 §5 states each game's status line count once. | `docs/spec/07-frontend.md` |
| A29-P-6 | Fixed in the spec. The corner is reserved at scroll position 0; the play screens fit without scrolling. | `docs/spec/07-frontend.md` §1 |
| A29-P-7 | Fixed in the spec. The tested rule covers the paths tile phase and the words rack; the paths marker phase and the pairs cards are recorded as not yet measured. | `docs/spec/07-frontend.md` §5, `docs/spec/10-roadmap.md` |
| A29-P-8 | Fixed, except that the paths reserve on the fourth player cell stays: without it the second row meets the button. | `games/paths/src/client/styles.ts`, `tests/e2e` |
| A29-P-9 | Fixed. Pairs reserves the corner for the fourth player cell too; the e2e checks every player in a six-player game at five widths. | `games/pairs/src/client/styles.ts` |
| A29-P-10 | Fixed. Stale spec lines updated. | `docs/spec/07-frontend.md`, `docs/spec/10-roadmap.md` |
| A29-P-11 | Fixed. A shortened list of refused words is hidden from assistive technology and the full list is read instead. | `games/words/src/client` |
| A29-P-12 | Fixed. The longest refusal is in the e2e and pinned by a unit test. | `tests/e2e/src/thumb-layout.spec.ts`, `games/words/src/client/status.test.ts` |
| A29-P-13 | Fixed. | `tests/e2e/src/thumb-layout.spec.ts` |
| A29-S-1 | Fixed. Names are shortened by grapheme before same names are told apart. | `games/paths/src/client/text.ts` |
| A29-S-2 | Fixed. The turn marker for screen readers comes before the name, with `aria-current`. | `games/*/src/client/Board.tsx` |
| A29-S-3 | Fixed. A warning that your marker would go out is never hidden, and choosing a tile clears an error. | `games/paths/src/client` |
| A29-S-4 | Fixed. Dialogs stack above the menu button; tested. | `apps/web/src/styles.css` |
| A29-S-5 | Fixed with A29-P-9. | `games/pairs/src/client/styles.ts` |
| A29-S-6 | Fixed with A29-S-1. | — |

The owner's own check found one more: the layout test's assumption that a deal always gives two different status texts. It now asserts what holds for any deal.
