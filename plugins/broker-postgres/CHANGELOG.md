# @temenosjs/broker-postgres

## 1.3.1

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

## 1.3.0

### Minor Changes

- 72b1a9e: When Postgres restarts, the broker now logs it through the app's logger as JSON (`broker lost its connection to Postgres; reconnecting`, then `broker reconnected to Postgres` with `downMs`) instead of Bun's plain-text `bun:sql LISTEN ... failed, retrying` line. New optional `logger` setting of `postgresBroker()` and the `BrokerLog` type.

### Patch Changes

- Updated dependencies [96b9ee4]
- Updated dependencies [72b1a9e]
  - temenos@1.7.0

## 1.2.1

### Patch Changes

- 022cc01: A subscription never runs more than `prefetch` deliveries at once: the claim query picks its rows in a materialized CTE, because Postgres could run the old `in (subquery … for update skip locked)` more than once and claim extra rows.
- Updated dependencies [a63186d]
- Updated dependencies [15f0553]
- Updated dependencies [c380886]
- Updated dependencies [e0f1120]
- Updated dependencies [022cc01]
- Updated dependencies [9f13508]
  - temenos@1.6.0

## 1.2.0

### Minor Changes

- 6b60e77: Read models and replay (ADR-115). `readModel(name, { reset }).from(Event, handler)` keeps a local copy of another service's data from its events. `tmn replay <name> --yes` rebuilds it from the messages the broker keeps (reset, then every message in the order it happened); `--since 2d --keep` applies recent ones over it. Brokers gain an optional `replay`: the memory broker, `@temenosjs/broker-postgres` and `@temenosjs/nats` implement it.
- 467fd22: Ordering keys and lag metrics for events between services (ADR-112). `event(name, schema, { version: 1, ordered: true })` keeps the messages of one key (the first `id`/`…Id` field, or `ordered: 'memberId'`) in order: each service handles them one at a time, a retry holds back only its key, and a message that could not be published holds back the later ones of its key. `/metrics` adds `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (drizzle outbox tables), and `temenos_consumer_pending` and `temenos_consumer_lag_seconds` per topic. The Postgres broker adds a `key` column on start; NATS publishes keyed messages to `events.<topic>.k<nn>` and gains the `orderedPartitions` option (default 8).

### Patch Changes

- Updated dependencies [4afdafb]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [467fd22]
  - temenos@1.2.0

## 1.1.0

### Minor Changes

- 088e1bb: New plugin `@temenosjs/broker-postgres` (ADR-109): the `Broker` contract on Postgres tables, so events between services need no new infrastructure. Every service points at one broker database; the plugin creates its schema on start, wakes subscribers with `pg_notify`, takes over deliveries of crashed instances after a lease, keeps messages 7 days and dead letters until retried or discarded. `tmn add broker-postgres` adds it.

### Patch Changes

- Updated dependencies [509cbb4]
- Updated dependencies [088e1bb]
- Updated dependencies [f1d69b4]
- Updated dependencies [4ba9169]
- Updated dependencies [87f1253]
- Updated dependencies [43d6ea9]
- Updated dependencies [088e1bb]
- Updated dependencies [2a0f935]
- Updated dependencies [90fc998]
- Updated dependencies [fc8fb4a]
  - temenos@1.1.0
