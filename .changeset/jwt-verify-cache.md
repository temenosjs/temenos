---
"@temenosjs/jwt": patch
---

Cheaper token checks: the HS256 key is imported once instead of on every request, and a token that verified is trusted for 30 seconds (or until its `exp`, if sooner), so an authenticated request costs about 11 µs instead of 28. A token that failed is never remembered, each request gets its own copy of the claims, and a `user()` that throws still makes the request anonymous.
