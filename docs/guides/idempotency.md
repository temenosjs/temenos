# Idempotency keys

A client that loses the connection after sending a payment cannot tell whether it went through. If
it retries, you might charge twice. An **idempotency key** fixes that: the client sends the same
`Idempotency-Key` header with every retry, and the server runs the request once.

```ts include=snippets/idempotency/idempotency.ts#route
```

Nothing else to write. When a request carries the header:

| Situation | Answer |
|---|---|
| First request with this key | Runs; its answer is remembered for 24 hours |
| Same key, same body, again | The remembered answer (same status and body) with `Idempotent-Replayed: true`; the handler does not run |
| Same key, a different body | `422 IDEMPOTENCY_KEY_REUSED` |
| Same key while the first is still running | `409 IDEMPOTENCY_IN_PROGRESS`: retry in a moment |
| The first request failed (4xx, 5xx, a timeout) | The key is free again; the retry runs |
| Key empty, over 255 characters or with spaces | `400 INVALID_IDEMPOTENCY_KEY` |

A request with no header behaves as it always did.

## Which routes

- Every **POST** honours the header. `idempotent: false` turns it off for one: two requests with the same key then run side by side, with no `409`.
- Any other method honours it only with `idempotent: true`.
- A webhook route never does (it has its own replay check).

## What counts as "the same"

A key belongs to **one user, one route and one method**: two members can use the same key, and the
same key on another route is a different request. The body is compared as parsed JSON, so key order
matters to the comparison: send the same bytes on a retry (any HTTP client does).
Validation runs first, so a request that is refused for a bad body does not use up its key.

## Where it is kept

In the app's [cache](cache.md). With `@temenosjs/redis` every instance honours one key. With no cache
plugin each instance keeps its own memory: two instances behind a load balancer can both run a retry
that lands on the other one. A cache that fails lets the request run without protection (it is logged).

## Good to know

- Only plain answers are remembered: data your handler returns, up to 256 KB. A handler that returns
  a `Response` (a file, a stream) is not, and its key is freed.
- The answer is remembered just after it is sent, so a retry in that same instant can still get `409 IDEMPOTENCY_IN_PROGRESS`: retrying again works.
- A request that is still running after 10 minutes stops holding its key.
- The status is replayed as it was. A POST that chose `200` itself is replayed as `201`: let a POST
  use the default, or set the status on a `201`.
