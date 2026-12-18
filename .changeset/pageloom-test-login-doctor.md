---
"temenos": patch
---

Rollback tests with the real login (`testApp(app, { database: 'rollback', auth: 'real' })`) now look the session up inside the test transaction, so a sign-up made in the test is accepted instead of answering 401. `tmn doctor` says when it may not read the migrations table instead of calling migrations unapplied, judges shared state from the cache plugin the loaded app really adds (a Redis plugin added only when `REDIS_URL` is set no longer counts when it is not), and names the queue the app uses instead of always mentioning pg-boss.
