# @temenosjs/broker-postgres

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
