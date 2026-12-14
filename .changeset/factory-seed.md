---
'@temenosjs/drizzle': minor
---

`defineFactory(db, table, builder)` makes test rows — `create`, `createMany`, `build` and `reload`
— with a deterministic `fake` derived from `seq`, so a failing test repeats. `defineSeed(name, fn)`
declares a named seed for `tmn db seed`. Both take the `database()`-wrapped `db`, so their writes
join an open transaction and `testApp({ database: 'rollback' })` undoes them.
