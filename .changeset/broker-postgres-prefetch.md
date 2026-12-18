---
"@temenosjs/broker-postgres": patch
---

A subscription never runs more than `prefetch` deliveries at once: the claim query picks its rows in a materialized CTE, because Postgres could run the old `in (subquery … for update skip locked)` more than once and claim extra rows.
