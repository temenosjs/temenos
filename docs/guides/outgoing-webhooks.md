# Send webhooks to your customers

Your customers want to know when something happens in your app, without asking your API every minute.
With outgoing webhooks they register an address, and your app sends each event there: signed, retried
for three days, and kept in a log they can read. You keep writing `emit()`, and nothing else in your
code changes.

To **receive** webhooks from a payment gateway or another service, see [Webhooks](./webhooks.md).

## 1. Add the plugin

```bash
tmn add webhooks
tmn db generate && tmn db migrate
```

This adds two tables (your customers' endpoints and the delivery log), writes
`src/webhooks/webhooks.ts`, and connects the plugin in `src/app.ts`. It needs `@temenosjs/drizzle`, on
Postgres, MySQL or SQLite.

Signing secrets are stored encrypted, so the app does not start without a key. Put one in `.env`, and in
your platform's secret store for production:

```bash
echo "ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env
```

## 2. Choose what customers can receive

These are the app's events, as you already declare them ([Events](./events.md)):

```ts include=snippets/outgoing-webhooks/app.ts#events
```

List the ones customers may see. Anything not listed never leaves your app:

```ts include=snippets/outgoing-webhooks/store.ts#options
```

List an event as it is, or describe it with `webhookEvent(Event, options)`:

| Option | What it does | Default |
|---|---|---|
| `data` | What customers get, when it should differ from the event's data. May be async, to load the whole object | the event's data |
| `owner` | Whose endpoints receive it: an id, a list of ids, or `null` for nobody | the tenant the event was emitted in |
| `name` | The event type customers see | the event's name |
| `description` | One line for the list of event types | none |

What you send is a public API: customers build on it. Add fields freely, and give an event a new
`name` (`'loan.created.v2'`) rather than removing or renaming a field.

## 3. Send

There is no send function. Every `emit` of a listed event goes to the endpoints that want it:

```ts include=snippets/outgoing-webhooks/app.ts#emit
```

Inside `transaction()` the event is stored with your data, so a customer never hears about a loan that
was rolled back. Give `drizzle()` an [outbox table](./events.md#make-events-durable) too: without it, an
event emitted just before a crash is lost.

### Apps without tenants

An endpoint belongs to an **owner**. In a [multi-tenant](./multi-tenancy.md) app that is the tenant, and
there is nothing to set. In any other app, say whose event it is and whose endpoints a user manages:

```ts include=snippets/outgoing-webhooks/owner.ts#owner
```

## 4. Let customers manage their endpoints

`webhookRoutes()` serves everything a settings page needs. Add it after the plugin:

```ts include=snippets/outgoing-webhooks/app.ts#app
```

> **Warning:** whoever can call these routes decides where the tenant's data is sent. Limit them with
> `role`, or with `guard` for your own check.

| Route | Does |
|---|---|
| `GET /webhooks` | Lists the endpoints |
| `POST /webhooks` | Adds one: `{ url, events?, description? }`. No `events` means all |
| `GET /webhooks/event-types` | Lists the event types, with the JSON schema of their data |
| `GET`, `PATCH`, `DELETE /webhooks/:id` | Reads, changes (`enabled` too) or removes one |
| `POST /webhooks/:id/rotate-secret` | Makes a new secret; `{ "revokeOld": true }` after a leak |
| `POST /webhooks/:id/test` | Sends a `webhook.test` event |
| `GET /webhooks/:id/deliveries` | The delivery log; filter with `status` and `eventType` |
| `GET /webhooks/:id/deliveries/:deliveryId` | Reads one delivery |
| `POST /webhooks/:id/deliveries/:deliveryId/resend` | Sends a finished delivery again |

Adding an endpoint answers its signing secret **once**. Show it to the customer then:

```json
{
  "id": "whe_5b0c0f0e6f8d4a7fb2f1c7a3d9e81234",
  "url": "https://example.com/hooks",
  "description": null,
  "events": ["loan.created"],
  "enabled": true,
  "disabledReason": null,
  "failingSince": null,
  "createdAt": "2026-12-22T09:30:00.000Z",
  "updatedAt": "2026-12-22T09:30:00.000Z",
  "secret": "whsec_…"
}
```

The same is available in your own code, for the current tenant or for `{ owner }`:

```ts include=snippets/outgoing-webhooks/manage.ts#manage
```

## 5. Tell customers how to check a delivery

Copy this section into your own documentation. Each delivery is a `POST` with a JSON body:

```http
POST /hooks HTTP/1.1
content-type: application/json
webhook-id: msg_0d3f6c0a1b2c4d5e8f90123456789abc
webhook-timestamp: 1798018200
webhook-signature: v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4=

{"type":"loan.created","timestamp":"2026-12-22T09:30:00.000Z","data":{"loanId":"l-7","memberId":"m-1"}}
```

The signature follows [Standard Webhooks](https://www.standardwebhooks.com), which has ready libraries for
most languages. A customer who uses Temenos JS needs one line:

```ts include=snippets/outgoing-webhooks/receiver.ts#receiver
```

Without a library, in JavaScript:

```ts include=snippets/outgoing-webhooks/verify.ts#verify
```

And tell them these four rules:

- **Answer `2xx` within 15 seconds**, and do slow work afterwards. Anything else counts as a failure.
- **Expect repeats.** The same event can arrive twice, with the same `webhook-id`: remember the ids you handled.
- **Do not rely on the order.** A retried event arrives after newer ones; `timestamp` says when it happened.
- **Answer `410 Gone`** to stop receiving events at that address.

## Retries and the delivery log

A delivery that fails is tried again after 5 seconds, 5 minutes, 30 minutes, then 2, 5, 10, 14, 20 and 24
hours: ten tries in about three days. An endpoint that answers with a longer `Retry-After` gets that wait,
up to a day.

Each delivery keeps its tries, with the status and the start of the answer, so a customer can see what their
server said:

```json
{
  "eventType": "loan.created",
  "status": "pending",
  "attempts": 1,
  "nextAttemptAt": "2026-12-22T09:30:05.210Z",
  "log": [
    {
      "at": "2026-12-22T09:30:00.120Z",
      "durationMs": 84,
      "status": 500,
      "error": "the endpoint answered 500",
      "response": "Internal Server Error"
    }
  ]
}
```

Waiting deliveries are in your database, so a restart or a deploy loses none, and several instances share the
work without sending one twice at the same time. Finished deliveries are deleted after 30 days (`keepFor`).

### When an endpoint keeps failing

Once every delivery to an endpoint has failed for 5 days, or it answers `410`, it is switched off and your app
emits `WebhookEndpointDisabled`. Tell the customer:

```ts include=snippets/outgoing-webhooks/disabled.ts#disabled
```

They switch it on again with `PATCH /webhooks/:id` and `{ "enabled": true }`. Events from the time it was off are
not sent; deliveries that failed before it was switched off can be resent.

Long before that, an endpoint that failed three times in a row is given a pause: nothing is sent to it for 5
seconds, then one delivery at a time, and each further failure doubles the pause (up to 5 minutes) until one
succeeds. Its deliveries wait and lose no try. `deliverWebhooks()` sends to paused endpoints too.

### One customer's slow endpoints do not hold up the others

Every owner gets a fair share of the sender: a fifth of `concurrency` (10 of the default 50) is always theirs,
and an owner uses more only while that many places stay free for the others. So a customer whose endpoints
never answer delays their own deliveries, not anyone else's. `POST /webhooks/:id/test` takes 10 calls a minute
per owner and a resend 60; over that the answer is `429`.

### Change a secret

```ts include=snippets/outgoing-webhooks/manage.ts#rotate
```

## Addresses inside your network

A customer chooses the address, and your server calls it. Without a check, they could enter an address that
only your server can reach, such as a database or your cloud's metadata service. So Temenos JS:

- accepts only `https://` addresses whose every IP is on the public internet. An address written as an internal
  IP or `localhost` is refused when it is entered; a host name is checked on each delivery, and the log says
  the same for a name that does not resolve and a name that resolves inside your network
- checks again on each delivery, and connects to the exact IP it checked, so a DNS record that changes in
  between does not help
- never follows a redirect, and never shows in the log which internal address a name had

In development and tests (`NODE_ENV` is `development` or `test`) `http://localhost` works too. Leave
`allowInternal` alone in production, unless every endpoint is entered by your own team.

## Test it

Under `NODE_ENV=test` nothing is sent by itself. Deliver events, then webhooks:

```ts include=snippets/outgoing-webhooks/outgoing-webhooks.test.ts#test
```

## Options

| Option | Meaning | Default |
|---|---|---|
| `store` | Where endpoints and deliveries are kept: `drizzleWebhookStore(db, tables)` | required |
| `events` | What customers can receive | required |
| `retry` | The waits between tries; one more try than waits | `['5s', '5m', '30m', '2h', '5h', '10h', '14h', '20h', '24h']` |
| `timeout` | How long an endpoint may take to answer, at most `'60s'` | `'15s'` |
| `concurrency` | Requests one instance has open at a time | `50` |
| `concurrencyPerEndpoint` | Of those, how many to one endpoint | `5` |
| `maxEndpoints` | Endpoints one owner may have | `20` |
| `disableAfter` | Switches an endpoint off after failing this long; `false` never does | `'5d'` |
| `keepFor` | How long finished deliveries stay in the log | `'30d'` |
| `deliver` | `false`: this instance stores deliveries but leaves sending to others | `true`, `false` in tests |
| `allowInternal` | Allows `http://` and internal addresses | only in development and tests |
| `userAgent` | The `User-Agent` header | `'Temenos-Webhooks/1'` |

[`/metrics`](./operations.md) counts tries in `webhook_deliveries_total` by `outcome`: `delivered`, `retried` or
`failed`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| App will not start: `Encryption needs a key` | `ENCRYPTION_KEY` is not set | `openssl rand -base64 32` |
| Log: `was sent to nobody: the event was emitted outside a tenant` | No tenant where `emit` ran | Give the event an `owner`, or emit inside `withTenant()` |
| `400 WEBHOOK_URL_NOT_ALLOWED` | The address is not `https://`, or is not public | Use a public address; a tunnel for a laptop |
| `400 WEBHOOK_EVENT_UNKNOWN` | The event type is not in `events` | List it, or check the spelling |
| `409 WEBHOOK_ENDPOINT_LIMIT` | The owner has `maxEndpoints` already | Remove one, or raise the limit |
| `409 WEBHOOK_ENDPOINT_DISABLED` on a test or resend | The endpoint is switched off | Switch it on first |
| `409 WEBHOOK_DELIVERY_PENDING` on a resend | It is still being tried | Wait for `nextAttemptAt` |
| The customer sees a wrong signature | They parsed the body before checking it | Check the raw text, then parse it |
| Deliveries stay `pending` with 0 attempts | Every instance has `deliver: false`, or the app is not running | Let one instance deliver |

## Related

- [Events](./events.md)
- [Webhooks](./webhooks.md): receiving them
- [Hashing and encryption](./crypto.md): changing `ENCRYPTION_KEY`
- [Plugin reference](/reference/plugins/webhooks)
