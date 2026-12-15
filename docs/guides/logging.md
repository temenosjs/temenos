# Logging

`logger` writes one JSON line per call, so logs can be searched and shipped as they are. Inside a
request it adds the `requestId` (and `userId` when someone is logged in) by itself, and it follows
the settings of the app that is running.

```ts include=snippets/logger/app.ts#app
```

```ts
import { logger } from 'temenos'

logger.info('loan created', { loanId: 12 })
logger.warn('book is overdue', { loanId: 12, days: 3 })
logger.error('reminder failed', { err })          // an Error logs its message, stack and cause
const log = logger.child({ module: 'loans' })     // adds module to every line
```

Levels: `debug`, `info`, `warn`, `error`. Set the lowest one written with
`createApp({ logger: { level } })`. The default is `info`, and `silent` (the default when
`NODE_ENV=test`) writes nothing.

## One line per request

Every response writes `{ msg: 'request', method, path, route, status, durationMs, requestId }`. With a [tracing](tracing.md) plugin installed, lines written inside a trace also carry `traceId` and `spanId`.
`route` is the pattern (`/loans/:id`), good for grouping. The query string is never logged. 5xx
responses are logged at `error`, everything else at `info`. An unexpected error also writes
`request failed` with the full error, so the stack is in the logs even though clients only see a
generic 500.

## When lines are written

Outside tests, lines go to standard output once per turn of the event loop instead of one write
per line: into a pipe (a container's log collector) that is the difference between about 2 and 6 µs
per request. Lines stay whole and in order. An `error` line is written at once, together with
everything before it, and whatever is still held when the process exits, a crash included, is
written before it ends. Only a process killed outright (`SIGKILL`, out of memory) can lose the
lines of its last turn. Under `NODE_ENV=test` every line is written as it is logged.

## What is hidden

Logged values are copied and cleaned before they are written:

- Fields marked `pii: true` or `secret: true` in any of your route schemas, by field name, at any
  depth. `Email()` and `Phone()` are `pii` already.
- The names `password`, `secret`, `token` (`accessToken`, `refresh_token`, `csrfToken`, ...),
  `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `apiKey` (`x-api-key`) and
  `privateKey`, always. Case, `-` and `_` do not matter, so a request's headers can be logged as an
  object and the credentials in them are hidden.
- A route parameter named like one of these, or flagged, or in your `redact` list: `/reset/:token`
  is logged as `/reset/[REDACTED]` (the `route` field still shows the pattern).
- Row values in database error messages (`Key (email)=(...)`, `Failing row contains (...)`): the
  column stays, the value goes.
- The values of `secret: true` environment variables, wherever they appear (also inside messages).
- Your own list: `redact: ['internalNote', 'payment.card.number']`. A plain name hides that field at
  any depth; a dotted path hides exactly that path, and `*` matches any key
  (`'payments.*.cvv'`).

The error tracker gets the same treatment: a failed request, job or event listener is reported as a
copy of the error with secret values and database row values removed from its message, stack and
causes (the class and fields such as `status` are kept), and the context holds only ids.

Hidden values become `[REDACTED]`. Redaction goes by field name, so an unrelated field that shares a
name with a flagged one is hidden too: that is the safe direction.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| No log lines in tests | `NODE_ENV=test` defaults to `silent` | Pass `logger: { level: 'info' }` to the app under test |
| `'verbose' is not a log level` | Unknown level | Use `debug`, `info`, `warn`, `error` or `silent` |
| A value you want hidden is visible | Its field is not flagged | Add `pii: true` to the schema field, or add it to `redact` |

## Related

- Errors (`requestId` in error bodies)
- Request context
