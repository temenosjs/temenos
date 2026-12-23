# Calling other services: `http` and `circuitBreaker`

`http` calls other services with a timeout, retries, and your request id forwarded, so one request
can be followed across services. `circuitBreaker` stops you from hammering a service that is down.

```ts include=snippets/http/http.ts#client
```

Calling another Temenos JS service of your own system? Use [`service()`](./microservices.md): a typed
client with the same timeouts, retries and breaker, plus service tokens.

## Calls

`http.get | post | put | patch | delete | head(url, options)` return an `HttpResponse`:
`status`, `ok`, `headers`, `url` and the body read once: `json<T>()`, `text()`, `bytes()`.

A redirect is followed, at most five times, and `url` is then the address the answer came from. On
the same origin the call goes on as it was. To another origin it goes on without the headers you
set (`authorization`, `cookie`, `x-api-key` and any other; `accept`, `accept-language` and
`user-agent` stay) and without the trace, and never with a body: a `307` or `308` that would send
the body to another origin fails with an `HttpError` instead. If the other address is the right
one, call it directly.

| Option | Meaning |
|---|---|
| `query` | Added to the address; `undefined` values are left out |
| `headers` | Request headers |
| `json` / `body` | A JSON body (sets `content-type`), or any other body. Not both |
| `timeout` | Per try. Default `'10s'` |
| `retry` | `false`, or `{ attempts: 3, delay: '200ms', maxDelay: '5s' }` |
| `idempotencyKey` | Sent as `Idempotency-Key`; makes a POST or PATCH safe to retry |
| `throwOnError` | Default `true`; `false` returns a non-2xx answer instead of throwing |
| `breaker` | A `circuitBreaker()` to run the call under |

`http.create({ baseUrl, headers, query, timeout, retry, breaker })` makes a client with defaults; a
call's own options win, and `client.create(...)` builds on it. An address that starts with `http://`
or `https://` ignores the base, and when it is of another origin the client's own `headers` are not
sent with it. A path must stay below the base: one that names another host (`//host`) or climbs out
with `..` is an error, so encode parts that come from a request with `encodeURIComponent()`. A relative address with no base is an error.

The request id of the current request goes out as `x-request-id` (unless you set one). Nothing else
is forwarded: pass an `authorization` header yourself.

## Errors

A non-2xx answer, a timeout or an unreachable service throws `HttpError`, after the retries:

- `reason`: `'status'`, `'timeout'` or `'network'`.
- `status`, `headers`, `body` (the first 4 KB as text): for `'status'`.
- `method` and `url`. The url never includes the query string, since it can hold tokens.

Unhandled, an `HttpError` is a `500` and is reported to the error tracker. Catch it where you can say
something better to the client.

## Retries

A call is retried on a network failure, a timeout, and `408`, `429`, `502`, `503`, `504`. A `500`, and
any other `4xx`, is not. The wait doubles each try, with jitter, and a `Retry-After` header is obeyed
(never longer than `maxDelay`).

- `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` retry by default.
- `POST` and `PATCH` retry only with an `idempotencyKey` or an explicit `retry`. A retried POST can
  otherwise create or charge twice, unless the other service dedupes it.
- `retry: false` never retries.

Every retry is logged at `warn` with the attempt and the wait.

## Circuit breaker

```ts include=snippets/http/http.ts#breaker
```

`circuitBreaker(fn, { name, failures: 5, within: '30s', resetAfter: '15s', isFailure })` returns a
function that works like `fn`. After `failures` failures within `within` the circuit **opens**: calls
throw `CircuitOpenError` at once and `fn` is not called. After `resetAfter` one trial call is let
through (the others are still refused): success closes the circuit, failure opens it again.

- A failure is any thrown error, except an `HttpError` for a `4xx` other than `429`: the service is up and
  refused you. Give `isFailure(error)` to decide yourself.
- `CircuitOpenError` is a `503` with code `CIRCUIT_OPEN` and `retryAfter` (seconds), so unhandled it
  reaches the client as "try later", not a crash.
- `breaker.state` is `'closed' | 'open' | 'half-open'`, `breaker.reset()` closes it.
- To protect `http` calls directly, pass the breaker to `http.create({ breaker })` or a call's
  `breaker` option: every call through it shares the state, retries included as one call.
- State is in this process's memory: each instance protects itself.

## In tests

`http` uses the global `fetch` when it is called: replace `globalThis.fetch` in a test (or start a
`Bun.serve` on port 0 and call it) and no real service is touched.
