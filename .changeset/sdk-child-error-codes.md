---
"@your-move/sdk": minor
---

`RESERVED_ERROR_CODES` gains the framework codes child profiles add to 05 §Errors (06 §9):
`CHILD_RESTRICTED`, `CHILD_NOT_ALLOWED`, `ADULT_CONFIRMATION_REQUIRED`, `STEP_UP_REQUIRED`,
`CONSENT_REQUIRED`, `TOO_MANY_CHILDREN` and `TOO_MANY_HOUSEHOLD_REQUESTS`. A game module may not use
them as its own error codes (02 §2.2).
