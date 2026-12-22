# Events

An event says that something happened (`loan.created`); listeners react to it (send an email,
update a count) without the code that caused it knowing they exist.

## Declare, listen, emit

```ts include=snippets/events/events.ts#event
```

`tmn gen event loan.created --module loans` writes the declaration (`LoanCreated`) into the module's
schema file for you.

A listener is added with `.use()`, in the module's service file or in `app.ts`. Name the function
(`async function notifyMember`): see [Delivery](#delivery).

```ts include=snippets/events/events.ts#listener
```

`emit` returns at once. Listeners never run inside the caller, and one that throws never affects it.

```ts include=snippets/events/events.ts#emit
```

Inside `transaction()` the event is stored **in the same transaction as your data** and delivered
after it commits. If the transaction rolls back, so does the event: a listener never hears about a
loan that was not saved. A savepoint that rolls back drops only its own events. Outside a
transaction the event is stored and delivered straight away.

Event data is JSON and is checked against the schema when you emit. Use ISO strings for dates, not
`Date` objects.

## Make events durable

Add the outbox table to your schema, generate a migration, and pass the table to the plugin:

```ts
// src/database/schema.ts
import { outboxTable } from '@temenosjs/drizzle'
export const outboxEvents = outboxTable() // table 'outbox_events'

// src/app.ts
createApp().use(drizzle(db, { outbox: outboxEvents }))
```

Without the table events are delivered from memory: one not delivered before a crash or restart is
lost, and a failed listener is not retried. In production the app logs a warning once.

## Delivery

Delivery is **at least once**. Right after the commit the instance that emitted the event delivers
it. Every instance also looks for stored events nobody has delivered (a crash, a failed listener)
every 5 seconds, and a lease keeps two instances from delivering the same event at the same time.

- A failing listener is retried after 10 s, then 20 s, 40 s and so on up to an hour, up to 8 tries.
  After that the event stays in the table as a dead letter (`failed_at` and `last_error` are set).
  The [job dashboard](./jobs-dashboard.md) lists these and can send them again.
- Delivered events are deleted from the table after 7 days (within an hour or so). Change it with
  `createApp({ outbox: { keep: '1d' } })`, or `keep: false` to keep every row. Events still waiting
  and dead letters are never deleted.
- A retry runs only the listeners that did not finish. They are matched by name: the function's
  name, or `on(Event, handler, { name: 'notify-member' })`. Two listeners of one event cannot share
  a name.
- Make listeners **safe to repeat**: a crash between the work and the record of it runs it again.
  `currentEvent()` answers `{ id }`, the same id each time a listener runs for one `emit`, so pass it on
  as an idempotency key or store it with what you write:

```ts include=snippets/events/current-event.ts#current-event
```

- A listener runs with the request id and user of the code that emitted the event, so its logs
  line up with the request.
- An event is stored only if the app that emits it has a listener for it. Listeners live in
  the same app, so this holds today; if a second service must hear events, add its listener to the app that emits.

## In tests

`await t.events.flush()` waits until every event emitted so far has been delivered. With
`database: 'rollback'` the stored events are undone with everything else.

## Shutdown

On shutdown the relay stops and deliveries in flight finish (within the shutdown timeout) before
plugins stop.

## To your customers

`@temenosjs/webhooks` sends the events you choose to addresses your customers register. See
[Send webhooks to your customers](./outgoing-webhooks.md).

## Between services

An event declared with a `version` (`event(name, schema, { version: 1 })`) also travels between
the services of a system, over a broker. See [Microservices](./microservices.md#events-between-services).
