# @temenosjs/nats

Carries events and commands between the services of a [system](https://temenosjs.github.io/temenos/guides/microservices) on [NATS JetStream](https://docs.nats.io/nats-concepts/jetstream). This is the broker for production: messages are stored, survive restarts and reach each service at least once. Your code only uses `emit` and `on`.

For a small system, or on your machine, [`@temenosjs/broker-postgres`](https://temenosjs.github.io/temenos/reference/plugins/broker-postgres) does the same with nothing but Postgres. Changing from one to the other is one line in `src/app.ts`.

An app that is not split into services does not need a broker.

## Install

In the folder of each service:

```bash
bunx temenos add nats
```

This adds the package, writes `.use(nats())` in `src/app.ts` and lists `NATS_URL` in `.env.example`. A new system can start with it: `tmn new system library --broker nats`.

## Set it up

1. Run a NATS server, version 2.12 or later, with JetStream on. On your machine:

   ```bash
   docker run --rm -p 4222:4222 nats:2 -js
   ```

   In production, run three servers as a cluster and give JetStream a disk.

2. Put its address in `.env` of every service:

   ```bash
   NATS_URL=nats://localhost:4222
   ```

3. In production give each service a user of its own, so it can publish only its own events. This writes the server's configuration from your contracts:

   ```bash
   tmn contracts permissions --out infra/nats/auth.conf
   ```

   Then the address of the loans service is `nats://loans:<password>@nats:4222`.

The plugin creates the two streams it needs on the first start.

## Usage

Declare the event once, in a package every service imports. The `version` is what makes it travel between services:

```ts
// packages/contracts/src/events/loans.events.ts: shared by every service of the system
export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String(), dueAt: t.String() }),
  { version: 1 },
)
```

The service that knows something happened emits it, in the transaction that saves the data:

```ts
// services/loans: emit inside the transaction that writes the loan
export const loanRoutes = routes('/loans').post(
  '/',
  ({ body, user }) =>
    transaction(async () => {
      const loanId = crypto.randomUUID() // the insert of the loan goes here
      emit(LoanOpened, { loanId, memberId: user.id, dueAt: body.dueAt })
      return { loanId }
    }),
  { body: t.Object({ dueAt: t.String() }) },
)
```

Any other service listens:

```ts
// services/notifications: the same `on` as in a monolith
export const loanNotices = on(LoanOpened, async function sendLoanNotice({ memberId, dueAt }) {
  notices.push(`${memberId}: due ${dueAt}`) // send the mail here
})
```

Every service has two tables in its own database, so no message is lost and none is handled twice:

```ts
// src/database/schema.ts of each service
export const outboxEvents = outboxTable()
export const inboxMessages = inboxTable()
```

Create them with `tmn db generate` and `tmn db migrate`. Then add the plugin to every service, after the database and before the modules:

```ts
// services/loans/src/app.ts
import { nats } from '@temenosjs/nats'
import { createApp } from 'temenos'
import { loanRoutes } from '../microservices/messaging'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'

export const app = createApp({ service: { name: 'loans' } }) // the name other services know it by
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(nats()) // NATS_URL
  .use(loanRoutes)
```

Two services that share a `name` count as one service with several instances, and each message goes to one of them. Different names each get the message.

### When order matters

Messages can overtake each other. Mark an event `ordered` and each service handles the messages of one loan one after another:

```ts
// each service handles the messages of one loan one at a time, in the order they were published
export const LoanStatusChanged = event(
  'loans.loan-status-changed',
  t.Object({ loanId: t.String(), status: t.Union([t.Literal('opened'), t.Literal('returned')]) }),
  { version: 1, ordered: true }, // ordered by loanId, the first id field; or ordered: 'memberId'
)
```

A message that is being retried holds back the later ones of its loan, and of the other loans in the same partition (`orderedPartitions`).

## Options

| Option | Default | What it does |
|---|---|---|
| `servers` | `NATS_URL` | The servers, comma separated |
| `stream` | `TEMENOS` | The stream that keeps the messages |
| `deadLetterStream` | `TEMENOS_DLQ` | The stream that keeps dead letters |
| `retentionDays` | `7` | How long messages are kept, for `tmn replay` |
| `duplicateWindowSeconds` | `120` | For how long a message published twice is recognised |
| `ackWaitSeconds` | `60` | How long a delivery may go unanswered, as after a crash, before another instance gets it |
| `orderedPartitions` | `8` | How many keys of an `ordered` event a service handles side by side |

Every service of a system uses the same values for the two streams.

## Environment variables

| Variable | What it is |
|---|---|
| `NATS_URL` | The address or addresses, with user and password. Default `nats://localhost:4222` |

## When it fails

| What happens | What the plugin does |
|---|---|
| A listener throws | It is tried again after 1, 2, 4 and 8 seconds. After 5 deliveries the message becomes a dead letter |
| The data does not match the event's schema | It becomes a dead letter at once |
| The broker is down | Requests keep working. Messages wait in the outbox table and go out when it is back. `/ready` answers `503` |
| An instance dies during a message | Another instance gets it after `ackWaitSeconds` |
| JetStream is off, or the server is too old | The app does not start: start the server with `-js`, version 2.12 or later |

Dead letters stay until you decide about them, in the terminal or in the [job dashboard](https://temenosjs.github.io/temenos/guides/jobs-dashboard):

```bash
tmn dlq list          # what failed, and why
tmn dlq retry 42      # deliver it again, after the fix
tmn dlq discard 42 --yes
```

## Testing

`memoryBroker()` connects the services in the test, so no broker has to run. Give the same one to each app:

```ts
const broker = memoryBroker()
const loansTest = testApp(loansApp, { overrides: [[Broker, broker]] })
const notificationsTest = testApp(notifications, { overrides: [[Broker, broker]] })
await notificationsTest.ready() // subscribes notifications to loans.loan-opened.v1

const opened = await loansTest.request('/loans', {
  user: { id: 'm1', role: 'member' },
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ dueAt: '2027-01-15' }),
})
expect(opened.status).toBe(201)
await loansTest.events.flush() // the outbox hands the message to the broker
await broker.settle() // notifications handles it
expect(broker.published('loans.loan-opened.v1')).toHaveLength(1)
expect(notices).toEqual(['m1: due 2027-01-15'])
```

See the [microservices guide](https://temenosjs.github.io/temenos/guides/microservices#events-between-services) for commands, sagas and copies of another service's data.
