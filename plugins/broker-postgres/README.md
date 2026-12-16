# @temenosjs/broker-postgres

A message broker on Postgres for the services of a Temenos system: events between services with
no new infrastructure. For small systems (about 1,000 events per second), local development and
tests; use `@temenosjs/nats` above that.

```bash
bun add @temenosjs/broker-postgres
```

```ts
import { brokerPostgres } from '@temenosjs/broker-postgres'

export const app = createApp({ service: { name: 'loans' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))
  .use(loanModule)
```

- Every service of the system points at the same database (`url`); it need not be any service's own.
- Options: `url` (required), `schema` (default `temenos_broker`), `max` connections (default 10),
  `pollMs` (default 1000), `leaseSeconds` (default 60), `retentionDays` (default 7).
- The broker creates its tables in its own schema on start: `messages` (kept for the retention, and
  the window in which a duplicate id is dropped), `subscriptions` (one row per topic and service)
  and `deliveries` (one row per message and service, claimed with `FOR UPDATE SKIP LOCKED`).
- `pg_notify` wakes the subscribers of a topic as soon as a message is published; a delivery whose
  instance crashed is taken by another one after `leaseSeconds`.
- Dead letters stay in `deliveries` until they are retried or discarded.

See the [microservices guide](https://temenosjs.github.io/temenos/guides/microservices#events-between-services).
