# @temenosjs/webhooks

Lets your customers hear about what happens in your app. A customer registers an address, and your app sends its events there: signed, tried again for three days when their server is down, and kept in a log they can read. You go on using `emit`; the plugin does the sending.

This is for webhooks you **send**. To receive one, see [webhooks](https://temenosjs.github.io/temenos/guides/webhooks).

## Install

It keeps its tables in your database, so the app needs [`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) first.

```bash
bunx temenos add webhooks
bunx temenos db generate && bunx temenos db migrate
```

This adds the package, two tables (your customers' endpoints and the log of deliveries) and `src/webhooks/webhooks.ts`, and connects the plugin in `src/app.ts`.

## Set it up

The secrets you share with customers are stored encrypted, so the app needs a key. Put one in `.env`, and another in your host's settings for production:

```bash
echo "ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env
```

Keep it safe: without it the stored secrets cannot be read.

## Usage

Say which events customers can receive, in `src/webhooks/webhooks.ts`:

```ts
export const webhookOptions: WebhooksOptions = {
  store: drizzleWebhookStore(db, {
    endpoints: webhookEndpointRows,
    deliveries: webhookDeliveryRows,
  }),
  events: [
    LoanCreated, // sent as it is
    webhookEvent(FinePaid, {
      description: 'A member paid a fine',
      // leaves `gatewayRef`, which is nobody else's business, out
      data: ({ fineId, memberId, amount }) => ({ fineId, memberId, amount }),
    }),
  ],
}
```

Connect it, with routes for customers to manage their endpoints:

```ts
// src/app.ts
export const app = createApp({ tenant: tenantFromSubdomain({ base: 'library.example' }) })
  .use(drizzle(db, { outbox: outboxEvents })) // an event is safe once the loan is saved
  .use(webhooks(webhookOptions))
  .use(webhookRoutes('/webhooks', { role: 'admin' })) // customers manage their own endpoints
  .use(loanModule)
```

Send by emitting the event, as you do for your own listeners:

```ts
export const loanModule = routes('/loans').post(
  '/',
  ({ body }) => {
    const loan = { loanId: 'l-7', memberId: body.memberId }
    emit(LoanCreated, loan) // reaches your listeners, and now your customers too
    return loan
  },
  { body: t.Object({ memberId: t.String() }) },
)
```

An event goes to the endpoints of the [tenant](https://temenosjs.github.io/temenos/guides/multi-tenancy) it happened in. An app without tenants says whose it is:

```ts
export const app = createApp()
  .use(
    webhooks({
      store,
      events: [webhookEvent(LoanCreated, { owner: (loan) => loan.memberId })],
    }),
  )
  .use(webhookRoutes('/webhooks', { owner: (user) => user.id }))
```

### What the customer does

They register an address. The answer has the secret, which is shown once:

```bash
curl -X POST https://acme.library.example/webhooks \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{ "url": "https://customer.example/hooks/library", "events": ["loan.created"] }'
```

Their server checks the signature. The format is [Standard Webhooks](https://www.standardwebhooks.com), which has libraries for many languages. In a Temenos JS app:

```ts
const hooks = routes('/hooks', { public: true }).post(
  '/library',
  ({ body }) => {
    handled.push(body.data)
    return { received: true }
  },
  {
    webhook: verifyWebhook('standard', WEBHOOK_SECRET), // the whole whsec_… string
    body: t.Object({ type: t.String(), timestamp: t.String(), data: t.Any() }),
  },
)
```

### From your own code

```ts
/** Adds an endpoint for the current tenant and sends it a first event. */
export async function connect(url: string) {
  const { id, secret } = await webhookEndpoints.create({ url, events: ['loan.created'] })
  await webhookEndpoints.test(id)
  return { id, secret } // show the secret now: it cannot be read again
}

/** Sends every delivery that failed for good once more, after the customer fixed their server. */
export async function resendFailed(endpointId: string) {
  const { data } = await webhookDeliveries.list({ endpointId, status: 'failed', limit: 100 })
  for (const delivery of data) await webhookDeliveries.resend(delivery.id)
  return data.length
}
```

## Options

| Option | Default | What it does |
|---|---|---|
| `store` | required | Where endpoints and deliveries are kept: `drizzleWebhookStore(db, tables)`, or `memoryWebhookStore()` in tests |
| `events` | required | The events customers can receive |
| `retry` | ten tries in about three days | The waits between tries |
| `timeout` | `'15s'` | How long an endpoint may take to answer |
| `concurrency` | `50` | Requests open at a time, per instance |
| `concurrencyPerEndpoint` | `5` | Requests open at a time to one endpoint |
| `maxEndpoints` | `20` | Endpoints one owner may have |
| `disableAfter` | `'5d'` | Switches an endpoint off after failing this long, or `false` |
| `keepFor` | `'30d'` | How long finished deliveries stay in the log |
| `deliver` | `true`, `false` in tests | `false` leaves sending to other instances |
| `allowInternal` | in development and tests | Allows `http://` and addresses inside your network. Leave it off in production |
| `userAgent` | `'Temenos-Webhooks/1'` | The `User-Agent` header |

The tables above are for Postgres. Import from `@temenosjs/webhooks/drizzle/mysql` or `/drizzle/sqlite` for the others.

## Environment variables

| Variable | What it is |
|---|---|
| `ENCRYPTION_KEY` | 32 random bytes in base64. The app does not start without it |

## When it fails

A customer's server that is down costs you nothing: the delivery waits in your database and is tried again after 5 seconds, 5 minutes, 30 minutes and then hours. After 5 days of failures the endpoint is switched off and `WebhookEndpointDisabled` is emitted, so you can tell them.

| What you see | Why | Fix |
|---|---|---|
| `was sent to nobody: the event was emitted outside a tenant` | There was no tenant where `emit` ran | Give the event an `owner`, or emit inside `withTenant()` |
| `400 WEBHOOK_URL_NOT_ALLOWED` | The address is not `https://`, or is not public | Use a public address, or a tunnel for a laptop |
| The customer sees a wrong signature | They parsed the body before checking it | Check the raw text, then parse it |
| Deliveries stay `pending` with no tries | Every instance has `deliver: false` | Let one instance deliver |

An address inside your network is always refused in production, so nobody can use your server to reach your database.

## Testing

Tests send nothing by themselves. Start a small server that stands in for the customer, and say when to deliver:

```ts
/** Stands in for a customer's server. */
const received: { headers: Headers; text: string }[] = []
let customer: ReturnType<typeof Bun.serve>
beforeAll(() => {
  customer = Bun.serve({
    port: 0,
    fetch: async (request) => {
      received.push({ headers: request.headers, text: await request.text() })
      return new Response('ok')
    },
  })
})
afterAll(() => customer.stop(true))

it('tells the customer about a loan', async () => {
  const test = testApp(app)
  await runWithContext(test, { tenantId: 'acme' }, async () => {
    await webhookEndpoints.create({ url: `http://localhost:${customer.port}/` })
    emit(LoanCreated, { loanId: 'l-7', memberId: 'm-1' })
  })
  await test.events.flush() // the event became a delivery
  await runWithContext(test, deliverWebhooks) // the delivery was sent
  expect(JSON.parse(received[0]?.text ?? '')).toMatchObject({
    type: 'loan.created',
    data: { loanId: 'l-7', memberId: 'm-1' },
  })
  await test.stop()
})
```

Set `ENCRYPTION_KEY` in `.env.test` too.

See the [outgoing webhooks guide](https://temenosjs.github.io/temenos/guides/outgoing-webhooks).
