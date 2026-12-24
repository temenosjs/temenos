# Transactions and context

How a service finds the current user, the request id, the tenant and the open database transaction without taking them as parameters.

## The problem

A handler calls a service, which calls another service, which writes to the database and sends an event. If each function took `user`, `requestId` and `tx` as parameters, every signature would be longer and every missed argument would be a bug: a write outside the transaction, a log line without the request id.

## The request context

Temenos JS keeps a small context for each request in Bun's `AsyncLocalStorage`. Everything a request calls, however deep, sees the same context, and two requests running at once never see each other's.

| In the context | Read it with |
|---|---|
| The logged-in user | `currentUser()` ([Read the current user anywhere](/guides/request-context)) |
| The request id and client address | `currentRequest()`; the id is also on every log line and error body |
| The tenant | `currentTenant()` ([Multi-tenancy](/guides/multi-tenancy)) |
| The open transaction | The `db` you wrapped with `database()` |

Jobs and event listeners run with the request id and user of the code that started them, so their logs line up with the request.

## Transactions

`database()` wraps your Drizzle client. Inside `transaction()`, that same `db` is the transaction, in any service that runs there:

```ts
await transaction(async () => {
  await loanService.create(input)      // uses the transaction
  await booksService.markOnLoan(id)     // so does this, without being told
})
```

- It commits when the callback finishes and rolls back when it throws.
- A `transaction()` inside another opens a savepoint, so a failed inner step undoes only its own writes.
- A request that times out rolls its open transaction back ([Routes](/guides/routes)).

[Database](/guides/database) has the full rules.

## Events and the outbox

`emit()` inside a transaction stores the event in the **same transaction** as your data and delivers it after the commit. If the transaction rolls back, the event never existed: a listener cannot hear about a loan that was not saved. Delivery is at least once, so listeners must be safe to run twice ([Events](/guides/events)).

## Why this design

- Services stay plain functions with short signatures, easy to test.
- The things that must not be forgotten (the transaction, the request id) cannot be forgotten.
- There is no per-request object graph to build, which is why no container is needed.

The trade-off is that the context is implicit. Code that runs outside a request, such as a script, has none: `currentUser()` returns `null`, and a function that needs a context says so in its error ([Common errors](/guides/request-context#common-errors)). Use `runWithContext(app, fn)` there, and `withTenant()` inside it.

## Related

- [Read the current user anywhere](/guides/request-context)
- [Database](/guides/database)
- [Events](/guides/events)
