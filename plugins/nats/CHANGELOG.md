# @temenosjs/nats

## 1.2.1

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

## 1.2.0

### Minor Changes

- 6b60e77: Read models and replay (ADR-115). `readModel(name, { reset }).from(Event, handler)` keeps a local copy of another service's data from its events. `tmn replay <name> --yes` rebuilds it from the messages the broker keeps (reset, then every message in the order it happened); `--since 2d --keep` applies recent ones over it. Brokers gain an optional `replay`: the memory broker, `@temenosjs/broker-postgres` and `@temenosjs/nats` implement it.
- 467fd22: Ordering keys and lag metrics for events between services (ADR-112). `event(name, schema, { version: 1, ordered: true })` keeps the messages of one key (the first `id`/`…Id` field, or `ordered: 'memberId'`) in order: each service handles them one at a time, a retry holds back only its key, and a message that could not be published holds back the later ones of its key. `/metrics` adds `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (drizzle outbox tables), and `temenos_consumer_pending` and `temenos_consumer_lag_seconds` per topic. The Postgres broker adds a `key` column on start; NATS publishes keyed messages to `events.<topic>.k<nn>` and gains the `orderedPartitions` option (default 8).

### Patch Changes

- 6b60e77: Security across services (ADR-116). `@temenosjs/jwt`: `jwt({ privateKey })` signs in users with a key pair and serves `/.well-known/jwks.json`, `sign({ privateKey })`, `previousKeys` for rotation; other services verify with `jwt({ jwks })`. Messages carry the acting user signed with `SERVICE_SECRET`, so listeners run as the same user, roles included. Contract fields marked `encrypt: true` travel encrypted with `MESSAGE_ENCRYPTION_KEY`; fields marked `pii`, `secret` or `encrypt` are redacted in logs and `tmn dlq`. New `tmn contracts permissions`: a NATS user per service that may publish only what its code emits or sends. `@temenosjs/nats` now sends the user and password of `nats://user:pass@host` (the client ignored them).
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

- 088e1bb: New plugin `@temenosjs/nats` (ADR-110): the `Broker` contract on NATS JetStream (server 2.12+), the default for production. One stream for events with the message id as `Nats-Msg-Id`, one durable pull consumer per service and event, redeliveries through `nak(delay)`, dead letters in their own stream and retried for one service only. `tmn add nats` adds it.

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
