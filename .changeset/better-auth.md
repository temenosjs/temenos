---
'@temenosjs/better-auth': minor
---

New package: `betterAuth(auth)` serves Better Auth under `/api/auth` and makes its session the
app's logged-in `user`. Roles come from the user object, so Better Auth's admin plugin works
without extra wiring, and `cookieBased` is reported so the CSRF checks can turn themselves on.
