---
"@temenosjs/drizzle": minor
---

`inboxTable()` (Postgres, MySQL and SQLite) and `drizzle(db, { inbox })`: a message from a broker is recorded in the same transaction as its listener's writes, so a message delivered twice runs once (ADR-107).
