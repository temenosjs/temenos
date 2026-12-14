---
'@temenosjs/drizzle': minor
---

New `outboxTable()` and `drizzle(db, { outbox })`: events emitted inside `transaction()` are stored
in your database with the business data, delivered after commit, and re-delivered by a relay (with
leases, so instances do not double-deliver) after a crash or a failed listener.
