---
'temenos': minor
---

New `cron(name, expression, handler, { timezone })`: runs on a schedule once across all instances. With a
queue plugin the queue schedules it; without one each instance keeps a timer and takes a Postgres
advisory lock. `DatabaseProvider` gets an optional `tryLock(key, work)`; `t.queue.run(name)` runs a cron in tests.
