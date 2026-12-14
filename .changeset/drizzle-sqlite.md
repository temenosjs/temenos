---
'@temenosjs/drizzle': minor
---

`@temenosjs/drizzle/sqlite` and `@temenosjs/drizzle/sqlite/columns` support SQLite through `bun:sqlite` and libsql / Turso: the plugin, constraint errors (`409 DUPLICATE`, `409 REFERENCE_ERROR`, `400`), the outbox and files tables, and the column helpers. Transactions are async-safe on `bun:sqlite` (a connection per transaction for a file, savepoints when nested). SQLite has no cross-process lock, so it provides no cron lock. `paginate()` search uses `LIKE` on SQLite.
