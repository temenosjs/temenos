---
"temenos": minor
"@temenosjs/drizzle": minor
---

Sagas (ADR-114). `defineSaga(name, { input, timeout }).step(name, { run, undo, waitFor, failOn, retries })` runs steps across services in order and undoes the finished ones in reverse when a step fails for good or the saga times out. Results are typed (`ctx.results`, `undo`'s argument); each step runs in a transaction with the saga's progress; a `waitFor` step finds its reply through the step's request id, or `match`. With `sagaTable()` from `@temenosjs/drizzle` (`drizzle(db, { sagas })`, Postgres, MySQL, SQLite) a saga resumes on another instance after a crash. New `tmn sagas list | show | retry`. `memorySagaStore()` in `temenos/testing`, `sagaStoreContract()` in `temenos/testing/contracts`.
