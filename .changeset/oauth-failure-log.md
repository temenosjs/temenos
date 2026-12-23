---
"@temenosjs/oauth": patch
---

A failed Google or GitHub sign-in is logged at `warn` with the provider's reason, such as `invalid_client` for a wrong secret. Pressing Cancel is not logged, and the person still sees only "Sign-in failed".
