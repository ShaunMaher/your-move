---
"@your-move/sdk": patch
---

`RESERVED_ERROR_CODES` gains the framework's child-profile error codes (05 §Errors, 06 §9):
`CHILD_NOT_ALLOWED`, `CHILD_RESTRICTED`, `ADULT_CONFIRMATION_REQUIRED`, `CONSENT_REQUIRED`,
`STEP_UP_REQUIRED`, `TOO_MANY_CHILDREN` and `TOO_MANY_HOUSEHOLD_REQUESTS`. A game module can no
longer use these as its own error codes.
