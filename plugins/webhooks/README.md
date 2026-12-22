# @temenosjs/webhooks

Outgoing webhooks: your customers register an address and receive your app's events there. Every delivery is signed, retried for three days, kept in a log, and never sent to an address inside your network.

## Install

```bash
tmn add webhooks     # or: bun add @temenosjs/webhooks
```

`tmn add` also writes the two tables and `src/webhooks/webhooks.ts`. Then run `tmn db generate` and `tmn db migrate`, and set `ENCRYPTION_KEY` (`openssl rand -base64 32`), which encrypts the signing secrets.

## Usage

```ts
import { webhookEvent, webhookRoutes, webhooks } from '@temenosjs/webhooks'
import { drizzleWebhookStore } from '@temenosjs/webhooks/drizzle'

const store = drizzleWebhookStore(db, {
  endpoints: webhookEndpointRows, // webhookEndpointTable() in your schema
  deliveries: webhookDeliveryRows, // webhookDeliveryTable()
})

export const app = createApp({ tenant: tenantFromSubdomain({ base: 'example.com' }) })
  .use(drizzle(db, { outbox: outboxEvents }))
  .use(webhooks({ store, events: [LoanCreated, webhookEvent(FinePaid, { description: 'A member paid a fine' })] }))
  .use(webhookRoutes('/webhooks', { role: 'admin' })) // customers manage their own endpoints
```

- Sending is `emit(LoanCreated, loan)`: each listed event goes to the endpoints of the tenant it happened in. Without tenants, say whose it is: `webhookEvent(LoanCreated, { owner: (loan) => loan.memberId })`.
- Signed as [Standard Webhooks](https://www.standardwebhooks.com). A Temenos app on the other side checks it with `verifyWebhook('standard', secret)`.
- In your own code: `webhookEndpoints` (`create`, `list`, `get`, `update`, `remove`, `rotateSecret`, `test`, `eventTypes`) and `webhookDeliveries` (`list`, `get`, `resend`).
- An endpoint that fails for 5 days is switched off, and `WebhookEndpointDisabled` is emitted.
- The tables are for Postgres; import from `@temenosjs/webhooks/drizzle/mysql` or `/drizzle/sqlite` for the others.
- Tests send nothing by themselves: `await t.events.flush()`, then `runWithContext(t, deliverWebhooks)`.

## Options

| Option | Meaning | Default |
|---|---|---|
| `store` | Where endpoints and deliveries are kept: `drizzleWebhookStore(db, tables)`, or `memoryWebhookStore()` in tests | required |
| `events` | The events customers can receive | required |
| `retry` | The waits between tries | ten tries in about three days |
| `timeout` | How long an endpoint may take to answer | `'15s'` |
| `concurrency`, `concurrencyPerEndpoint` | Requests open at a time per instance, and to one endpoint | `50`, `5` |
| `maxEndpoints` | Endpoints one owner may have | `20` |
| `disableAfter` | Switches an endpoint off after failing this long, or `false` | `'5d'` |
| `keepFor` | How long finished deliveries stay in the log | `'30d'` |
| `deliver` | `false` leaves sending to other instances | `true`, `false` in tests |
| `allowInternal` | Allows `http://` and addresses inside your network | only in development and tests |
| `userAgent` | The `User-Agent` header | `'Temenos-Webhooks/1'` |

See the [outgoing webhooks guide](https://temenosjs.github.io/temenos/guides/outgoing-webhooks).
