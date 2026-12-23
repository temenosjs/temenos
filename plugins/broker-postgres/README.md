# @temenosjs/broker-postgres

Carries events and commands between the services of a [system](https://temenosjs.github.io/temenos/guides/microservices) through a Postgres database, so there is nothing new to run. Messages are stored, survive restarts and reach each service at least once. Your code only uses `emit` and `on`.

It is meant for small systems (up to about 1,000 events a second), your own machine and tests. Above that use [`@temenosjs/nats`](https://temenosjs.github.io/temenos/reference/plugins/nats). Changing from one to the other is one line in `src/app.ts`.

An app that is not split into services does not need a broker.

## Install

In the folder of each service:

```bash
bunx temenos add broker-postgres
```

This adds the package, writes `.use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))` in `src/app.ts` and declares `BROKER_DATABASE_URL` in `src/config/env.ts`. A new system made with `tmn new system library` has it already.

## Set it up

1. Create one database for the messages. It belongs to the system, not to a service:

   ```bash
   createdb broker
   ```

2. Put the same address in `.env` of every service:

   ```bash
   BROKER_DATABASE_URL=postgres://postgres:postgres@localhost:5432/broker
   ```

The plugin creates its tables on the first start, in a schema of its own. The database user needs the right to create one. Connect to Postgres directly and not through a pooler in transaction mode: the plugin uses `LISTEN` to hear about new messages.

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
import { brokerPostgres } from '@temenosjs/broker-postgres'
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import { loanRoutes } from '../microservices/messaging'
import { env } from './config/env'
import { db } from './database/db'
import { inboxMessages, outboxEvents } from './database/schema'

export const app = createApp({ service: { name: 'loans' } }) // the name other services know it by
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
  .use(brokerPostgres({ url: env.BROKER_DATABASE_URL })) // the same address in every service
  .use(loanRoutes)
```

Two services that share a `name` count as one service with several instances, and each message goes to one of them. Different names each get the message.

## Options

| Option | Default | What it does |
|---|---|---|
| `url` | required | The database all services share for messages |
| `schema` | `temenos_broker` | The schema its tables are in |
| `max` | `10` | Database connections per instance |
| `pollMs` | `1000` | How often it looks for messages it was not told about |
| `leaseSeconds` | `60` | How long an instance may hold a message, as after a crash, before another gets it |
| `retentionDays` | `7` | How long messages are kept, for `tmn replay` and to recognise one published twice |

It reads no environment variables of its own.

## When it fails

| What happens | What the plugin does |
|---|---|
| A listener throws | It is tried again after 1, 2, 4 and 8 seconds. After 5 deliveries the message becomes a dead letter |
| The data does not match the event's schema | It becomes a dead letter at once |
| The broker is down | Requests keep working. Messages wait in the outbox table and go out when it is back. `/ready` answers `503` |
| An instance dies during a message | Another instance gets it after `leaseSeconds` |

Dead letters stay until you decide about them, in the terminal or in the [job dashboard](https://temenosjs.github.io/temenos/guides/jobs-dashboard):

```bash
tmn dlq list          # what failed, and why
tmn dlq retry 42      # deliver it again, after the fix
tmn dlq discard 42 --yes
```

### Looking inside

The tables are plain Postgres. `messages` holds what was published, `subscriptions` which service listens to what, and `deliveries` one row for each message and service, with the dead letters.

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
