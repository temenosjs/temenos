---
'temenos': minor
'@temenosjs/mongoose': minor
'@temenosjs/typeorm': minor
---

Two more database plugins (ADR-182): `@temenosjs/mongoose` and `@temenosjs/typeorm` (Postgres). Models, repositories, `db.manager` and query builders join `transaction()` by themselves, with no session or manager to pass along. Both have the outbox, the files table, the audit log, the cron lock, clear constraint errors and `testApp({ database: 'rollback' })`. Add one with `tmn add mongoose` or `tmn add typeorm`.
