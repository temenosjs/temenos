# Request limits

Two limits stop one request from tying up the server: how **big** the body may be, and how **long**
the handler may run.

```ts include=snippets/limits/limits.ts#routes
```

## Body size

`createApp({ bodyLimit })` sets the largest body any route accepts. It takes bytes, or a string
such as `'512kb'`, `'1mb'` or `'1gb'`, and the default is **1 MB**. A route changes it for itself with
the `bodyLimit` route option, which is how an upload route accepts more (or a tiny route accepts
less, such as a login).

Over the limit the answer is `413` with `code: 'PAYLOAD_TOO_LARGE'` and the limit in `details`. The
check uses the request's `Content-Length` and happens **before the body is read**, so the handler
never runs and a huge upload costs almost nothing.

The route's limit is also written into the OpenAPI operation as `x-body-limit` (bytes).

## Timeout

Every route has 30 seconds to answer, then the client gets `408` with `code: 'REQUEST_TIMEOUT'`.
`timeout: '2m'` changes it for one route. The handler itself cannot be cancelled and keeps running;
only the response is cut short, so do not rely on the timeout to stop work. Send slow work to a job.

What the timeout does guarantee is that a request answered `408` changes no data afterwards: the
`transaction()` it had open is rolled back when its callback ends (events included), and it cannot
open another one (both throw `REQUEST_TIMEOUT`). Writes made outside `transaction()` are not
covered. To also stop a slow query itself, set `statement_timeout` and
`idle_in_transaction_session_timeout` on the database role (see [Database](database.md)).

A request that is still waiting for a database connection when it is answered `408`, or when its
client hangs up, does not start its transaction at all once the connection comes.

## Good to know

- A body with **no declared length** (chunked transfer) cannot be counted before it is read, so the server
  itself stops it at **twice the largest limit in the app** (2 MB with the default limit, more if a route
  raises its own) once the app is listening. Normal API clients and every webhook provider send a length.
- A request you make by hand with `app.handle(new Request(...))` has no `Content-Length` unless you
  add it, so the limit does not apply in that kind of test. Add the header to test it, as above.
- A limit is not a security boundary against an authenticated user uploading many files: combine it
  with [rate limiting](rate-limiting.md).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `413` on a legitimate upload | The route is still on the app default | `bodyLimit: '20mb'` on that route |
| `The bodyLimit … is not a size` at startup | A value like `'big'` or `'10'` | Bytes, or a unit: `'512kb'`, `'1mb'` |
| `408` on a slow report | The 30 s default | `timeout: '2m'`, or make it a job |
| The limit is ignored in a test | A hand-made `Request` has no `Content-Length` | Add the header |
