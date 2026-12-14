---
'@temenosjs/drizzle': patch
---

The plugin now declares a `health` check — one `select 1` — so a readiness check can tell whether
the database is reachable, and reports the driver's own message when it is not.
