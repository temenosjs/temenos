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
`createApp({ logger: { level } })` or the `LOG_LEVEL` environment variable. The default is `info`,
and `silent` (the default when `NODE_ENV=test`) writes nothing.

## One line per request

Every response writes `{ msg: 'request', method, path, route, status, durationMs, requestId }`, plus
`userId` and `tenantId` when there are. With a [tracing](tracing.md) plugin installed, lines written
inside a trace also carry `traceId` and `spanId`. `route` is the pattern (`/loans/:id`), good for
grouping. The query string is never logged. 5xx responses are logged at `error`, everything else at
`info`, and successful `/health`, `/ready` and `/metrics` calls at `debug`, so probes do not fill
the log. An unexpected error also writes `request failed` with the full error, so the stack is in
the logs even though clients only see a generic 500.

`logger.requests` tunes these lines:

| Option | Does |
|---|---|
| `requests: { slowMs: 500 }` | A request slower than 500 ms is written at `warn` with `slow: true` |
| `requests: { sampleRate: 0.1 }` | Keeps one successful request line in ten. Failed (400 and up) and slow requests are always written |
| `requests: false` | No request lines at all (your own lines are still written) |

## Slow queries and N+1

With a database plugin, two things that make an app slow are logged at `warn`, from the first run:

```json
{"level":"warn","msg":"slow query","requestId":"4f1c9a2","durationMs":812.4,"query":"select * from \"loans\" where \"member_id\" = ?"}
{"level":"warn","msg":"one request ran the same query many times (N+1)","route":"/loans","times":40,"durationMs":96.1,"query":"select * from \"members\" where \"id\" = ?"}
```

The first is one query over 500 ms. The second is a list that loads something for each of its rows:
fetch them together instead, with a join, your ORM's relations, or one `where id in (...)`. It is
logged once a minute for each route and query, and only for requests, since a job may well work in a
loop. Values never appear: strings and numbers in a statement become `?`.

| Option | Does |
|---|---|
| `queries: { slowMs: 200 }` | Another limit for a slow query. `false`: do not log them |
| `queries: { repeated: 25 }` | How often one request may run the same query (default 10). `false`: do not check |
| `queries: false` | Neither |

A request over `requests.slowMs` also gets `queries` and `queriesMs` on its line: how many queries it
ran and how long they took together, so you see at once whether the time went to the database.

Every database plugin reports its queries: Drizzle, Prisma (8 given `{ pool }`, 7 with a driver adapter), Kysely (given
`{ pool }`), TypeORM, MikroORM, Sequelize, MongoDB, Mongoose and DynamoDB. For a client none of them knows, call
`queryStarted(statement)` before the query and the function it returns after it.

## A blocked event loop

JavaScript runs one thing at a time: while a handler computes for a second, every other request
waits, `/health` included. When the app was blocked for 200 ms or longer, the log says so and names
what ran, the most likely first:

```json
{"level":"warn","msg":"the event loop was blocked: no other request could be answered meanwhile. Move the heavy work to a job that runs in another process","blockedMs":1240,"cpuMs":1238,"running":["GET /reports/:id"]}
```

Move work like a large export, a PDF or an image into a [job](jobs.md) that runs in a separate worker
(`bullmq({ process: false })` in the API); a job in the same process blocks it just the same. When
`cpuMs` is far below `blockedMs` the line says `the process stood still` instead: a CPU limit that is
too low, a machine that is too busy, or a synchronous call such as `readFileSync`.

The same names are logged once a minute at most. Set another limit with `logger: { blockedMs: 500 }`,
or `false` for none.

## Readable lines in a terminal

In a terminal, outside production, lines are written for people instead of machines:

```text
09:41:02.123 INFO  GET /books/12 200 3.42ms  requestId=4f1c9a2  route=/books/:id
09:41:02.311 INFO  loan created  loanId=12  memberId=m1
09:41:03.020 ERROR reminder failed  err=connection refused
    Error: connection refused
      at send (src/modules/loans/loans.service.ts:41:11)
```

The fields are the same as in the JSON line, redaction included. Anywhere else (a container, a pipe,
`NODE_ENV=production`) lines are JSON. Choose with `createApp({ logger: { format: 'json' } })` or
`LOG_FORMAT=json|pretty`. `NO_COLOR` turns the colours off. `tmn dev --all` shows each service's
lines in the readable format too.

## Levels for one part of the app

Turn up one module, plugin or job without drowning in the rest:

```ts
createApp({ logger: { level: 'warn', levels: { loans: 'debug', redis: 'info' } } })
```

A name in `levels` matches the `module`, `plugin` or `job` field of a line: plugins and jobs name
themselves, and a module does it with `const log = logger.child({ module: 'loans' })`. The narrowest
one wins, so a job in the loans module follows its own entry before the module's.

To change a level while the app runs (to look into a problem in production without a restart):

```ts
import { setLogLevel } from 'temenos'

const before = setLogLevel(app, 'debug', 'loans') // only the loans module
setLogLevel(app, 'debug')                         // the whole app; returns the old level
```

Wire it to an admin-only route or a signal of your own: Temenos JS does not open one for you.

## Sending logs elsewhere

Standard output is the place for logs: a container platform, systemd or a log agent (Vector, Fluent
Bit, the Datadog or Grafana agent) collects it. To send them to an OpenTelemetry collector as well,
each line linked to its trace, use `opentelemetry({ logs: true })` from
[`@temenosjs/opentelemetry`](tracing.md). A plugin of your own can receive every line through
`onLog` in its `setup`:

```ts
definePlugin({
  name: 'log-shipper',
  setup: ({ onLog }) => onLog((record) => queue.push(record)), // after levels and redaction
})
```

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
- Names of credentials, always, however they are put together: `password` (`newPassword`,
  `password_confirmation`), `secret` (`clientSecret`, `secretKey`), names that end in `token`
  (`accessToken`, `x-service-token`), `authorization`, `cookie`, `set-cookie`, `apiKey`
  (`x-api-key`), `privateKey`, `signature` (`stripe-signature`, `x-hub-signature-256`),
  `sessionId`, `dsn`, `connectionString`, `otp`, `cvv`, `cvc`, `cardNumber` and the like. Case,
  `-` and `_` do not matter, so a request's headers can be logged as an object (or as a list of
  pairs) and the credentials in them are hidden. Names are judged word by word: `tokenCount`,
  `maxTokens`, `author`, `secretary` and `cacheKey` are logged.
- The password inside an address, wherever the address is written: `postgres://app:hunter2@db/library`
  is logged as `postgres://app:[REDACTED]@db/library`. A long `Bearer` or `Basic` credential in a
  text is removed too.
- A route parameter named like one of these, or flagged, or in your `redact` list: `/reset/:token`
  is logged as `/reset/[REDACTED]` (the `route` field still shows the pattern).
- Row values in database errors. A database driver's error keeps its SQLSTATE and the names of the
  constraint, table and column; the values the database quotes in its message
  (`Key (email)=(...)`, `invalid input value for enum plan: "..."`, `value "..." is out of range`)
  are removed, and so are the values a query ran with. Text your own SQL raises (`RAISE EXCEPTION`,
  `SIGNAL`) is replaced whole, since it can hold anything: log what you need before you raise.
- The values of `secret: true` environment variables, wherever they appear (also inside messages).
- Your own list: `redact: ['internalNote', 'payment.card.number']`. A plain name hides that field at
  any depth; a dotted path hides exactly that path, and `*` matches any key
  (`'payments.*.cvv'`).

The error tracker and the trace spans get the same treatment: a failed request, transaction, job,
outgoing call or event listener is reported as a copy of the error with secret values and database
row values removed from its message, stack and causes (the class and fields such as `status` are
kept), and the context holds only ids.

A field that cannot be read (a getter that throws) is written as `[Unreadable]`: a log call never
throws.

Hidden values become `[REDACTED]`. Redaction goes by field name, so an unrelated field that shares a
name with a flagged one is hidden too: that is the safe direction.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| No log lines in tests | `NODE_ENV=test` defaults to `silent` | Pass `logger: { level: 'info' }` to the app under test, or run with `LOG_LEVEL=debug` |
| Coloured lines in a log file | `LOG_FORMAT=pretty` or `format: 'pretty'` outside a terminal | Leave both unset, or set `LOG_FORMAT=json` |
| `levels` has no effect | The line has no `module`, `plugin` or `job` field with that name | Log through `logger.child({ module: 'loans' })` |
| `'verbose' is not a log level` | Unknown level | Use `debug`, `info`, `warn`, `error` or `silent` |
| A value you want hidden is visible | Its field is not flagged | Add `pii: true` to the schema field, or add it to `redact` |

## Related

- Errors (`requestId` in error bodies)
- Request context
