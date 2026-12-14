---
'@temenosjs/jwt': minor
---

New package: `jwt({ secret })` or `jwt({ jwks })` verifies a bearer token and makes its claims the
logged-in user — `sub` is the id and other claims ride along, so a `role` claim is the role. A
forged, expired or unreadable token is nobody, never a 500. `sign()` issues tokens for apps that
run their own login.
