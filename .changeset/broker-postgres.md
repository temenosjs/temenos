---
"@temenosjs/broker-postgres": minor
"temenos": patch
---

New plugin `@temenosjs/broker-postgres` (ADR-109): the `Broker` contract on Postgres tables, so events between services need no new infrastructure. Every service points at one broker database; the plugin creates its schema on start, wakes subscribers with `pg_notify`, takes over deliveries of crashed instances after a lease, keeps messages 7 days and dead letters until retried or discarded. `tmn add broker-postgres` adds it.
