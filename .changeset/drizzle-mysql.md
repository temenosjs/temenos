---
'@temenosjs/drizzle': minor
---

`@temenosjs/drizzle/mysql` and `@temenosjs/drizzle/mysql/columns` support MySQL 8+ and MariaDB 10.6+: the plugin, constraint errors (`409 DUPLICATE`, `409 REFERENCE_ERROR`, `400`), `GET_LOCK` cron locks, the outbox and files tables, and the column helpers. `resource()`, `defineFactory()` and `updateVersioned()` now read rows back after a write where the database has no `RETURNING`; `paginate()` search uses `LIKE` on MySQL.
