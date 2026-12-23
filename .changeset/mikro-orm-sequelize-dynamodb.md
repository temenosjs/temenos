---
'temenos': minor
'@temenosjs/mikro-orm': minor
'@temenosjs/sequelize': minor
'@temenosjs/dynamodb': minor
---

Three more database plugins (ADR-183). `@temenosjs/mikro-orm` (Postgres) makes `orm.em` the entity manager of the current request and of the open `transaction()`. `@temenosjs/sequelize` (Sequelize 6, Postgres) makes models and `db.query()` join `transaction()` by themselves. `@temenosjs/dynamodb` sends the writes of a `transaction()` together at its end, all or none, and keeps events, files, the audit log and cron locks in one table; `testApp({ database: 'rollback' })` cannot work on it and says so. Add one with `tmn add mikro-orm`, `tmn add sequelize` or `tmn add dynamodb`.
