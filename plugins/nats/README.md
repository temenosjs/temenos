# @temenosjs/nats

A message broker on NATS JetStream for the services of a Temenos system: the default for
production. Needs NATS server 2.12 or later with JetStream on (`nats-server -js`).

```bash
bun add @temenosjs/nats
```

```ts
import { nats } from '@temenosjs/nats'

export const app = createApp({ service: { name: 'loans' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(nats())
  .use(loanModule)
```

- `NATS_URL` (or the `servers` option; comma-separated, credentials in the URL: `nats://loans:<password>@nats:4222`; `tmn contracts permissions` makes a user per service). Options: `stream`
  (default `TEMENOS`), `deadLetterStream` (`TEMENOS_DLQ`), `retentionDays` (7),
  `duplicateWindowSeconds` (120), `ackWaitSeconds` (60), `orderedPartitions` (8).
- Creates or updates the two streams on start. Events are published to `events.<topic>` with the
  message id as `Nats-Msg-Id`, so a second publish within the duplicate window is dropped.
- Each service gets one durable pull consumer per event it listens to, shared by its instances.
  Redeliveries wait through `nak(delay)`; a delivery with no answer (a crashed instance) comes back
  after `ackWaitSeconds`.
- An ordered event (`event(…, { ordered: true })`) is published to one of 64 key buckets,
  `events.<topic>.k<nn>`. Each service reads it through `orderedPartitions` consumers with one
  message in flight each, so the messages of a key are handled in order and a retry holds back the
  keys of its partition.
- A dead letter is copied to `dlq.<service>.<topic>` and terminated; retrying it delivers it again
  to that service only.

See the [microservices guide](https://temenosjs.github.io/temenos/guides/microservices#events-between-services).
