# Microservices: a workspace and typed calls between services

Start with one app and clean modules. When a module needs its own scaling, team or release pace,
it can become a **service**: a normal Temenos JS app that other services call with a typed client.
This page covers the workspace, calls between services, service tokens, internal routes,
events and commands over a broker, sagas, the gateway, testing, moving a module out of an app and
deploying the system.

New to services? [Microservices from the start](/guides/microservices-start) explains the ideas in
plain words, and [Example: a library system of services](/guides/example-system) builds a whole
system step by step.

## The workspace

A system is one repository with a folder per service and a `temenos.workspace.ts` at its root:

```ts include=snippets/microservices/workspace.ts#workspace
```

Each service is a whole Temenos JS app with its own `package.json`. A service package exports its
source, so others can import its `App` type without a build step:

```json
{ "name": "@library/catalog", "exports": { ".": "./src/app.ts" } }
```

`defineWorkspace` checks the file: service names are lowercase words joined by `-`, every service
has its own folder inside the workspace and its own port. `broker` (`'postgres'` by default, or
`'nats'`) is read by the messaging support that comes later.

Start one with the CLI: `tmn new system library-system`, `docker compose up -d` for its
development Postgres, `bun install`, then `tmn gen service catalog` for each service, `bun install`
again, and `tmn dev --all` to create the databases and first migrations and run every service
with one log. See
[the CLI guide](./cli.md#a-system-of-services-tmn-new-system-tmn-gen-service-tmn-dev-all-tmn-doctor-system-tmn-build-all).

## A service is an app with a name

```ts include=snippets/microservices/catalog.ts#app
```

`service: { name }` is the app's identity: the calls it makes are signed with it, and the calls it
takes must be meant for it. Without the option, the `SERVICE_NAME` environment variable is used.

## Calling another service

Make one client per service in a shared file, typed with the other service's `App`:

```ts include=snippets/microservices/loans.ts#client
```

Then call its routes the way a test does. The data, the inputs and the other service's own error
codes are typed:

```ts include=snippets/microservices/loans.ts#call
```

Narrow the error by `status` first: `error.status === 404` gives `error.value.code` as exactly the
callee's `'NOT_FOUND'`.

### Where the other service is

| In order | Used when |
|---|---|
| `service('catalog', { url })` | Given |
| `CATALOG_URL` | Set (`<NAME>_URL`, with `-` as `_`) |
| `http://localhost:<port>` from `temenos.workspace.ts` | `NODE_ENV` is not `production` and the app runs inside the workspace |

With `NODE_ENV=production`, the app checks at `listen()` that every client has an address and
refuses to start otherwise, naming the variable to set. Elsewhere the first call to a service
without an address fails with that message.

### What every call does

| | Default | Option |
|---|---|---|
| Timeout per try | `'3s'` | `timeout` |
| Retries | `GET`, `HEAD`, `PUT`, `DELETE`; `POST`/`PATCH` only with an `Idempotency-Key` header; on a network failure, a timeout, `408`, `429`, `502`, `503`, `504`; 3 tries | `retry` (`false` or `{ attempts, delay, maxDelay }`) |
| Circuit breaker | Opens after 5 failures in 30 s, for 15 s. A `4xx` answer is not a failure | `breaker` (`false` or `{ failures, within, resetAfter }`) |
| Bulkhead | At most 100 calls in flight from this process | `bulkhead` |
| Deadline | Inside a request, no try runs past the request's own deadline (30 s, or the route's `timeout`), and no retry starts after it | |
| Forwarded | `x-request-id`, the trace (`traceparent`), a service token with the current user and tenant, the time left as `x-timeout-ms` | |

The breaker and the bulkhead belong to the client, which is why each service gets one shared
client.

The deadline travels down the chain. A route with `timeout: '2s'` that calls `loans`, which calls
`catalog`, gives `loans` what is left of the 2 seconds, and `loans` gives `catalog` what is left of
that: each service's request deadline is no later than its caller's. When the end client has given
up, nobody down the chain keeps working or retrying for it; the call answers `504 SERVICE_TIMEOUT` at
once. Calls made outside a request (a listener, a saga step, a job) have only their own timeout.

The time left travels in the `x-timeout-ms` header, and a service takes it only from a call with a
valid service token. The header means nothing on a request from anyone else: a visitor cannot
shorten a request, and a gateway (`forwarder()`) and `apiProxy()` do not pass a visitor's own
`x-timeout-ms` on.

### When there is no answer

A call that gets no answer still returns a typed error with the standard error body, so one
`if (error)` handles everything:

| `error.status` | `error.value.code` | When |
|---|---|---|
| `504` | `SERVICE_TIMEOUT` | No answer within the timeout, after the retries |
| `503` | `SERVICE_UNAVAILABLE` | The service could not be reached |
| `503` | `CIRCUIT_OPEN` | Too many recent failures; the call was not made |
| `503` | `SERVICE_BUSY` | 100 calls already in flight |

`throw error` from a handler answers the end client `503 SERVICE_UNAVAILABLE` when the other
service failed or did not answer, and `502 BAD_GATEWAY` when it refused the request (a `4xx`):

```json
{
  "statusCode": 503,
  "error": "Service Unavailable",
  "message": "The 'catalog' service is unavailable",
  "code": "SERVICE_UNAVAILABLE",
  "requestId": "9b2c0d7e5a1f4e3c"
}
```

## Service tokens

Every call carries a short-lived token in `x-service-token`, signed with the system's shared
secret. It names the caller, the service it is for and the user the caller acts for.

| Variable | Meaning |
|---|---|
| `SERVICE_SECRET` | One long random secret shared by every service of the system (at least 32 characters; `openssl rand -base64 32`). In production a service does not start without it, or with a short or plainly not random one |
| `SERVICE_SECRET_PREVIOUS` | Secrets still accepted while you rotate, comma-separated. Set the new `SERVICE_SECRET` everywhere, then drop the old one |
| `JOBS_UNSIGNED_TENANT_UNTIL` | Only while upgrading: until this time (ISO 8601, at most 31 days ahead) jobs stored with a tenant and no signature still run in it. See [jobs](jobs.md#the-tenant-of-a-job) |
| `SAGAS_UNSIGNED_REPLIES_UNTIL` | Only while upgrading: until this time (ISO 8601, at most 31 days ahead) a message without a signature may still answer a saga step. See [sagas](#sagas) |
| `SERVICE_NAME` | The app's name when `createApp({ service })` is not given |

The service that gets the call checks the signature, the time (a token lives 60 seconds) and that
the token is for it. A call with a token that fails any check is refused with
`401 INVALID_SERVICE_TOKEN`. A valid token's user becomes the request's `user`, on every route,
as if they had logged in to this service. `callerService()` from `temenos/services` names the
calling service. Every service of a system signs with the same `SERVICE_SECRET`, so that name is
what the caller says it is: good for logs and for routing, not a wall between services you do not
trust equally. Put those in separate systems with separate secrets.

## Security across services

### Users: sign in once, verify everywhere

One service signs in users (say `members`). Give it a key pair instead of a shared secret: it
signs tokens with the private key and publishes the public one, so every other service can check
a token and none of them holds anything that could forge one.

```ts
// services/members/src/app.ts: signs in users
import { jwt, sign } from '@temenosjs/jwt'

app.use(jwt({ privateKey: env.JWT_PRIVATE_KEY, issuer: 'members', audience: 'library' }))
// in the login route
const token = await sign({ sub: member.id, role: member.role }, { privateKey: env.JWT_PRIVATE_KEY, issuer: 'members', audience: 'library' })

// services/loans/src/app.ts: only verifies
app.use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json`, issuer: 'members', audience: 'library' }))
```

Make the key with `openssl genpkey -algorithm ed25519` (EC P-256 and RSA work too); an env file
can hold it on one line with `\n` for the line breaks. To change it, set the new key and put the
old public key in `previousKeys` until the old tokens have expired.

### The acting user travels with messages

A message carries the user the work was done for. With `SERVICE_SECRET` set, the whole user
(roles included) is signed into the message, and the consumer's listener runs as that user, the
same as a call between services. A message that names a user without a signature that checks goes
to the dead-letter queue instead of running as that user: whoever can write to the broker cannot
act as a user of their choice. Without `SERVICE_SECRET` nothing is signed and only the user id is
known. The user is stored with the message, so keep the user object small: the id, roles and
tenant, not the email address.

### The tenant travels too

In a multi-tenant system (`createApp({ tenant })`, see [multi-tenancy](./multi-tenancy.md)), the
tenant of the work goes with every call and message, signed like the user: in the service token of a
`service()` call, and in a `temenos-tenant` header of each event and command. The other service runs
the call or the listener for that tenant, so `currentTenant()` answers it, and row-level security or
the tenant's schema apply in its transactions as they do in the first service. A service behind the
gateway needs no tenant resolver of its own: the gateway finds the tenant once and passes it on.

The caller's tenant wins over the callee's own resolver, so a header naming another tenant cannot
change it. A message whose tenant does not check against `SERVICE_SECRET` goes to the dead-letter
queue instead of running for no tenant (or the wrong one). Without `SERVICE_SECRET` the tenant
travels unsigned.

### Who may publish what

`tmn contracts permissions` writes a NATS `authorization` block with one user per service. Each may
publish only the events and commands its own code emits or sends, plus its own retries and dead
letters, so a service cannot publish on another service's topic:

```bash
tmn contracts permissions --out infra/nats/auth.conf   # include it in nats-server.conf
```

Each service connects with its own user (`NATS_URL=nats://loans:<password>@nats:4222`); the server
reads the passwords from `NATS_PASSWORD_<SERVICE>`. Run it again when a service starts emitting
something new.

### Personal data in messages

Mark fields in the contracts package:

```ts
export const MemberJoined = event(
  'members.member-joined',
  t.Object({
    memberId: t.String(),
    email: t.String({ encrypt: true }), // stored and sent encrypted
    phone: t.String({ pii: true }), // never in logs or dead-letter views
  }),
  { version: 1 },
)
```

- `encrypt: true` (string fields) are encrypted with `MESSAGE_ENCRYPTION_KEY` (AES-256-GCM, the
  same key in every service; `MESSAGE_ENCRYPTION_KEYS_PREVIOUS` during a change) before the message
  leaves the outbox, and decrypted before the listener runs. The broker, its storage and the
  dead-letter queue only ever hold the encrypted text. A service without the key sends such a
  message to the dead-letter queue.
- `pii: true`, `secret: true` and `encrypt: true` fields are replaced with `[REDACTED]` in every
  log line of the app and in `tmn dlq list` and `show`.

### One trace across services

With `@temenosjs/opentelemetry` in each service, a message continues the trace of the request that
emitted it: the consumer's span hangs under that request, so one trace shows caller → loans →
broker → notifications. Log lines inside it carry `traceId` and `spanId`.

## Internal routes

Routes that only other services may call go in a module with `internal: true`:

```ts include=snippets/microservices/catalog.ts#callee
```

- A call without a valid service token is refused with `401 SERVICE_TOKEN_REQUIRED`.
- No login is needed; `user` is the user the calling service acts for, or `null`.
- They are left out of the API reference, and `tmn routes` shows their access as `internal`.
- A module cannot be both `public` and `internal`.

## Events between services

Use an event when other services should react to something that happened, without the caller
waiting for them. Declare it once, in the system's contracts package, with a `version`:

```ts include=snippets/microservices/messaging.ts#contract
```

The version is what makes it an event between services. In an app with a broker plugin, `emit`
publishes it to the topic `loans.loan-opened.v1`, and every service with an `on` for it receives
it. In an app without a broker it is delivered in-process like any other event, so a module keeps
the same code when it becomes a service. Events without a version never leave their app.

The service that emits uses `emit` as always, inside the transaction that writes the data:

```ts include=snippets/microservices/messaging.ts#emit
```

The service that reacts uses `on` as always:

```ts include=snippets/microservices/messaging.ts#on
```

Each service needs a name (it names the consumer group and the source of its messages) and, for
reliable delivery, two tables in its own database:

```ts include=snippets/microservices/messaging.ts#tables
```

```ts include=snippets/microservices/messaging.ts#apps
```

What happens underneath:

- **Outbox.** `emit` writes the message to the outbox table in your transaction. It is handed to
  the broker right after the commit, and nothing is published for work that rolled back. If the
  broker is down, the message waits in the outbox and is retried until the broker takes it.
- **At least once, once per service.** Every subscribing service receives each message; when a
  service runs several instances, one of them handles it.
- **Inbox.** Each listener records the message in the inbox table in the same transaction as its
  own writes, so a message delivered twice is handled once. Records are kept for 7 days.
- **Retries and dead letters.** A listener that throws is retried with a growing delay (1 s, 2 s,
  4 s, 8 s). After 5 deliveries, or at once when the data does not match the event's schema, the
  message goes to the broker's dead-letter queue, from where it can be retried or discarded:
  with [`tmn dlq`](./cli.md#tmn-dlq), or in the browser with the [job dashboard](./jobs-dashboard.md).
- **Context.** The listener runs as the user the work was done for, with the request id of the
  request that emitted it, and continues its trace when a tracing plugin is installed.

Make listeners safe to run again: a listener that fails after sending a mail sends it again on
the retry. Listeners of the same event in one service are retried independently: one that
finished is not run again when another fails.

### Order

Messages are not ordered by default: a service handles several at once, and a retried one comes
back after later ones. When a consumer needs the order of the messages about one thing (a loan
that is opened, then returned), mark the event `ordered`:

```ts include=snippets/microservices/messaging.ts#ordered
```

Each service then handles the messages of one key one at a time, in the order they were
published. A message being retried holds back the later messages of its key until it succeeds or
goes to the dead-letter queue; messages of other keys keep flowing (NATS spreads keys over
`orderedPartitions` consumers, 8 by default, so a retry also holds the keys that share its
partition). On the publishing side, messages of one key reach the broker in commit order: one
that cannot be published yet (the broker is down) holds back the later ones of its key.

Order holds for writes your service makes one after another for a key, which is what a row lock
or a status check on the loan gives you. Two instances emitting for the same key at the same
instant have no order between them. Ordering costs throughput, so use it only where a consumer
needs it.

### Read models

A service that often reads data another service owns (the loans service shows book titles) keeps
its own copy, updated by that service's events, instead of calling it on every request. Declare
the copy as a read model:

```ts include=snippets/microservices/read-models.ts#read-model
```

`.from` is a listener like `on`, with the same delivery. Marking it a read model lets you rebuild
the copy from the messages the broker keeps (7 days by default), for a new service, after fixing
a handler, or after adding a column:

```bash
tmn replay                              # the read models of the app and the events each copies
tmn replay book-titles --yes            # reset, then every kept message, in the order it happened
tmn replay book-titles --since 2d --keep # only the last two days, applied over the copy
```

Write handlers as upserts and deletes, so a message applied twice, or replayed, leaves the same
rows.

### Brokers

`@temenosjs/nats` (NATS JetStream) is the broker for production; `@temenosjs/broker-postgres`
needs nothing but a Postgres database that every service reaches, for small systems and local
development. Add one to every service with `tmn add nats` or `tmn add broker-postgres`; switching
changes that one line, never a handler.

### How much an instance takes at once

One instance handles at most 5 messages at once, across all its events and commands, because each
holds a database connection while it runs and requests need the rest of the pool (10 by default).
Raise it with the pool, or for handlers that mostly wait on other services:

```ts
createApp({ service: { name: 'notifications', concurrency: 20 } })
```

When the database stops answering, a failing listener does not burn its 5 tries on the outage: the
instance stops taking messages (its subscriptions close and the messages wait in the broker), checks
the database every 2 seconds, and takes messages again once it answers. The message that found the
outage is delivered again later. A listener that fails while the database answers is retried and
dead-lettered as before.

### How large a message may be

A message to the broker may be at most 1 MB, headers included, the default limit of most brokers. A
larger `emit` or `send` throws at once, so the request fails instead of leaving a message in the
outbox that the broker refuses on every try. Send ids and let consumers read the rest, or put large
data in [storage](./storage.md) and send its key. Change the limit with your broker's:

```ts
createApp({ service: { name: 'catalog', maxMessageSize: '256kb' } })   // SQS's limit, for example
```

### Dead letters

```bash
tmn dlq list                      # the newest messages a service gave up on, with why
tmn dlq show 42                   # one in full: payload, request id, reason
tmn dlq retry 42                  # deliver it again to its service, once the cause is fixed
tmn dlq discard 42 --yes          # delete it for good
```

With `ops: { metrics: true }`, `/metrics` reports:

| Metric | What it tells you |
|---|---|
| `temenos_outbox_pending`, `temenos_outbox_lag_seconds` | Messages written and not handed to the broker yet, and the age of the oldest: rising means the broker is unreachable |
| `temenos_consumer_pending{topic}`, `temenos_consumer_lag_seconds{topic}` | Messages waiting for this service on the broker: rising means it handles them slower than they arrive (NATS reports 0 for the age) |
| `temenos_messages_published_total{topic}`, `temenos_messages_handled_total{topic,outcome}` | What this instance published and handled (`ack`, `retry`, `dead`) |
| `temenos_dead_letters{service}` | Messages this service gave up on: alert when above zero |
| `temenos_messages_in_progress` | Messages this instance is handling now: at its `concurrency` for long means it is the bottleneck |
| `temenos_messaging_paused` | `1` while this instance takes no messages because its database does not answer |

[Dashboards and alerts](./operations.md#dashboards-and-alerts) has a ready-made Grafana dashboard and
Prometheus alert rules for these.

Each handled message also logs one line, `message handled`, with its topic, id, sending service,
attempt and duration, so `tmn dev --all` shows the flow across services. A message still being
handled after 10 seconds gets the database checked: when it does not answer, a warning says so
(`the database does not answer: messages wait until it does`), and another line when it is back.

## Commands

An event says something happened, and any service may react. A command asks one service to do
something: "charge this late fine". Declare it in the contracts package with the service that
owns it:

```ts include=snippets/microservices/contracts.ts#command
```

Any service sends it, the same way it emits an event: inside a transaction it is stored with your
data and sent after the commit.

```ts include=snippets/microservices/contracts.ts#send
```

The owner handles it, with exactly one `handle` in the system:

```ts include=snippets/microservices/contracts.ts#handle
```

Delivery is the same as for events: outbox, at least once, inbox, retries and the dead-letter
queue. A `handle` in a service other than the owner, or two in one app, stops the app at start;
`tmn doctor --system` checks the whole system. Without a broker, `send` runs this app's `handle`
in-process, so a monolith keeps the same code. Use a command when the result is not needed now;
when it is, call the service over HTTP.

## Sagas

Some work spans services and must not stop half done: borrowing a book checks the member, reserves
a copy in the catalog service and opens a loan. If the loan cannot be opened, the copy has to be
released again. A saga runs such steps in order, and when one fails for good, or the saga times
out, it undoes the finished steps in reverse order.

```ts include=snippets/microservices/sagas.ts#saga
```

Add it to the app and start it from a route or a service. `start` stores the saga and returns its
id at once; the steps run in the background. Inside `transaction()` the saga is stored with your
data and starts after the commit.

```ts include=snippets/microservices/sagas.ts#start
```

How the steps behave:

- **Results.** What a step's `run` returns is its result. Later steps read it, typed, in
  `ctx.results`, and its `undo` gets it.
- **Retries.** A step that throws is tried again (3 more times by default, `retries` to change it,
  with a growing delay); then the saga undoes. `ctx.fail(reason)` fails at once, for a refusal
  that a retry would not change.
- **Waiting.** A step with `waitFor` runs, then waits until the event arrives; the event's data is
  its result. An event in `failOn` fails the step instead (its own undo does not run: the work was
  refused), and the saga's error says why: the event's `reason` or `message` field when it has
  one (`reserve-copy: catalog.copy-unavailable: no copy left`), else its data. To word it
  yourself, give ``failOn: { event, reason: (data, input) => `only ${data.available} left` }``.
  The reply is found automatically: work a step starts runs with the request id
  `<request>.saga:<id>:<step name>` (for example `…saga:7f3c…:reserve-copy`), the command's
  handler keeps it, and so does the event it emits.
  When the event comes from other work, give `waitFor: { event, match: (data, input) => … }`.
- **Who may answer a step.** With `SERVICE_SECRET` set, every message a service publishes is
  signed (its id, topic, type, request id and payload), and a step is completed or failed only by
  a signed message, or by an event emitted in the saga's own process. A message without a valid
  signature is handled by your other listeners as before, but it does not move a saga (an error
  is logged, `saga reply ignored`), and a saga request id it carries is not kept. So someone who
  can write to the broker but does not hold the secret cannot finish or undo a saga. Without
  `SERVICE_SECRET` nothing is signed and any message on the broker can answer a step.
  **Upgrading:** a service still on a version that does not sign yet sends replies with no
  signature, and sagas waiting on them would stay waiting. For the time of the upgrade set
  `SAGAS_UNSIGNED_REPLIES_UNTIL` (ISO 8601, at most 31 days ahead, such as
  `2027-01-31T00:00:00Z`) on the services that run sagas, or upgrade the services that answer
  steps before the ones that run the sagas.
- **One request id for the whole flow.** That request id starts with the id of the request that
  started the saga, so `tmn dev --all --grep <id of POST /loans>` shows every step, command and
  event of that borrow, in every service.
- **Timeout.** With `timeout`, a saga that has not finished in time is undone, including the step
  it is waiting on (its `undo` gets `undefined` when the event never came).
- **A reply that comes too late.** The other service may only have been down: its command waited
  in the broker and ran when it came back, after the saga had given up. When that step's reply
  arrives, its `undo` runs again, now with the reply as the result, so a charge taken late is
  refunded and a copy reserved late is put back. The log shows it as `undone` with the reason. So
  write each `undo` to do nothing when its result is `undefined` (as above), and to be safe to run
  twice (`ctx.key` is the same both times). This works for replies found through the request id;
  with `match`, a late reply is not tied to a saga and is ignored.
- **Undo.** Undos are retried 10 times; if one keeps failing the saga stops as `failed` and needs
  a person: `tmn sagas show <id>` says why, `tmn sagas retry <id>` carries on once it is fixed.
- **The end.** `.onDone((input, results, ctx) => …)` runs once every step finished, and
  `.onUndone((input, reason, ctx) => …)` once the saga has been undone, with why. Each runs in a
  transaction with the saga's final state and is tried again if it throws: the place to mark the
  loan open, or cancelled with its reason.

```ts
export const BorrowSaga = defineSaga('borrow-book', { input: BorrowInput, timeout: '2m' })
  .step('reserve-copy', { run, waitFor: CopyReserved, failOn: CopyUnavailable })
  .step('open-loan', { run: openLoan, undo: cancelLoan })
  .onDone((input, results) => borrowRequests.markOpen(input, results['open-loan'].loanId))
  .onUndone((input, reason) => borrowRequests.markRefused(input, reason))
```

Each step's `run` runs in a database transaction together with the saga's progress, so the step's
own writes happen exactly once. A crash can still run a step again on another instance: anything
it does outside the service (a command, a call) should be safe to repeat, using `ctx.key` as the
idempotency key. Commands are already de-duplicated by the receiving service's inbox.

To survive restarts, sagas are stored in a table of the service's own database. Without one they
are kept in memory, which is fine for tests and lost on restart:

```ts
// src/database/schema.ts
export const sagaRuns = sagaTable() // from @temenosjs/drizzle

// src/app.ts
createApp({ service: { name: 'loans' } })
  .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages, sagas: sagaRuns }))
```

**Changing a saga's steps.** Runs already in flight carry on when you deploy a saga with other
steps, because a run tracks its steps by name, not by position:

- A step you add runs in the runs that have not got to it yet; runs past it skip it.
- A step you remove is skipped by runs that have not got to it. A run that is waiting on it is
  undone (its reply has nowhere to go), and the log says why.
- An undo only undoes the steps that ran in that run, so a run that never charged is never
  refunded, even if you added a charge step before the step it waits on.
- Renaming a step is removing one and adding another. Keep the name while runs may be in flight.
- At start, each instance warns about in-flight runs whose steps are no longer in the saga, and a
  step taken out after it ran is logged as an error when its undo is due, since the undo is gone.
  Check what such a step did by hand.

Every instance looks for sagas that are due every few seconds: one whose instance crashed (its
lease ran out), a retry, a timeout. So a saga carries on after a restart, on whichever instance
gets to it first.

```bash
tmn sagas list --status failed,compensating   # the runs that need a look
tmn sagas show 3f2a…                          # one run step by step
tmn sagas retry 3f2a…                         # a failed run carries on undoing
```

## Contracts and versions

Every service builds against the same `packages/contracts`, so a contract can only change in ways
its consumers survive: add an event or a command, or add an optional field. Anything else breaks
a service that has not been redeployed yet: removing or renaming a field, changing a type, making
a field required, removing a version, moving a command to another owner.

To make such a change, add the next version next to the old one and keep publishing both while
the consumers move:

```ts include=snippets/microservices/contracts.ts#versions
```

`emit(LoanReturned, …)` now publishes `loans.loan-returned.v2` and, from the same data,
`loans.loan-returned.v1`. Services listening to v1 keep working; move them one by one to
`on(LoanReturned, …)`, then delete v1 and its `alsoAs`.

`packages/contracts/contracts.json` records the contracts as last accepted. `tmn contracts check`
compares the package with it and fails on a break, so run it in CI (`bun run contracts` in a
system made with `tmn new system`):

```bash
tmn contracts check                    # fails (exit 1) on a breaking change
tmn contracts update                   # records compatible changes; commit contracts.json
tmn contracts update --accept-breaking # records a break, once no service uses what it removes
tmn contracts graph                    # which services publish and consume each contract
```

## The gateway

A system can put one public entry point in front of its services with `@temenosjs/gateway`: a
Temenos JS app of its own (so it has health, readiness, metrics, CORS and rate limits) with one plugin.

```ts
// services/gateway/src/app.ts
import { gateway } from '@temenosjs/gateway'
import { jwt } from '@temenosjs/jwt'

export const app = createApp({ service: { name: 'gateway' } })
  .use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json`, issuer: 'members', audience: 'library' }))
  .use(
    gateway({
      routes: { '/catalog': 'catalog', '/loans': 'loans', '/members': 'members' },
      rateLimit: { max: 120, per: '1m', by: 'user' },
    }),
  )
```

- `/catalog/books/b1` goes to the catalog service as `/books/b1`, found like any `service()` client
  (`CATALOG_URL`, or the workspace in development), with the same timeout, retries, circuit breaker
  and limit of calls in flight. A service that is down or slow answers `503` or `504`.
- The gateway checks who the user is, once, and passes the user on in the service token. The
  `authorization`, `cookie` and `x-api-key` headers stay at the gateway. Services see the user with
  `currentUser()`, but no calling service, so their `internal` routes refuse the call. Their
  health, readiness, metrics and docs routes are not reachable through it either, and a service
  answers `404` to a call from the gateway on its health, readiness and metrics routes whatever
  their path. With `auth: 'pass'` those headers go on for services that check them themselves.
- A user who logged in with an API key (`@temenosjs/api-keys`) keeps that key's limits in every
  service behind the gateway, and on each `service()` call after it: the token carries the key's
  prefix, id, tenant, scopes and `data`, so `requireScope()` and `currentApiKey()` answer there as
  they do at the gateway. The key itself never leaves the gateway.
- The gateway's `/docs` shows every service's routes under its prefix.
- Live connections pass through. An event stream (`realtime.stream`) is sent on as it arrives, and
  the call's timeout only covers the wait for the service to answer. A WebSocket is joined to the
  service's own `.ws()` route, with the user in the service token; the service still checks the
  login, role and messages. Sockets need the service's real address, so `testSystem` (services
  inside one process) cannot carry them: test them over ports.

A frontend gets one typed client over the whole system:

```ts
import { treaty } from '@elysiajs/eden'
import type { SystemApp } from 'temenos/services'
import type { App as CatalogApp } from '@library/catalog'
import type { App as LoansApp } from '@library/loans'

const api = treaty<SystemApp<{ catalog: CatalogApp; loans: LoansApp }>>('https://api.library.example')
const { data: book } = await api.catalog.books({ id: 'b1' }).get()
```

The gateway is optional: a system can expose its services directly or put any reverse proxy in front.

## Testing

### Several services in one test

`testSystem` runs the services of a system in one process. Each is a `testApp`, they share an
in-memory broker, and every `service('<name>')` client calls the service of that name in the same
process, still through its timeout, retries and circuit breaker, with a real signed service token.
Retries and relays wait milliseconds instead of seconds, so a test of an outage ends at once.

```ts
import { testSystem } from 'temenos/testing'

const system = testSystem({ catalog: catalogApp, loans: loansApp, notifications: notificationsApp })
await system.ready()

const res = await system.loans.as('member-1').loans.post({ bookId: 'b1' })
expect(res.status).toBe(201)
await system.settle() // every message delivered, every listener done
expect(system.notifications.mail.sent).toHaveLength(1)
await system.stop()
```

Name each service as its `service()` clients do; each app's `createApp({ service: { name } })` must
be the same name.

Each service is a `testApp`, with the same clients: `system.loans.client` calls it with nobody
logged in (a public route, or a check that a route needs a login), and `system.loans.as(user)` as
that user.

```ts
const res = await system.catalog.client.books.get()
expect(res.status).toBe(200)
```

When each service reads its own settings at import, such as a database per service, import each
app with its own variables in `withEnv`, which puts the old values back after the import:

```ts
import { testSystem, withEnv } from 'temenos/testing'

const { app: loans } = await withEnv({ DATABASE_URL: process.env.LOANS_TEST_URL }, () =>
  import('@library/loans'),
)
const { app: catalog } = await withEnv({ DATABASE_URL: process.env.CATALOG_TEST_URL }, () =>
  import('@library/catalog'),
)
const system = testSystem({ loans, catalog })
```

### Failures

`system.faults` makes things go wrong on purpose; `heal()` ends it.

| Fault | What happens |
|---|---|
| `down('catalog')` | calls fail as if it were not running: `503 SERVICE_UNAVAILABLE` after retries |
| `slow('catalog', '5s')` | it answers after 5 s: past the caller's timeout, `504` |
| `failing('catalog', 500)` | it answers every call with that status |
| `brokerDown()` | publishes fail; with an outbox nothing is lost and the messages go out once healed |
| `duplicate()` | every message published so far is delivered again; the inbox runs each listener once |
| `duplicate((m) => m.topic === 'loans.loan-opened.v1')` | only the messages it picks are delivered again |
| `outOfOrder(async () => { ... })` | the messages the work publishes arrive in reverse |

```ts
system.faults.down('catalog')
const res = await system.loans.as('member-1').loans.post({ bookId: 'b1' })
expect(res.status).toBe(503)
system.faults.heal()
```

### A fake of another service

To test one service alone, fake the services it calls. The fake is typed by the other service's
`App`: answers must match its routes.

```ts
import { fakeService, testApp } from 'temenos/testing'
import type { App as CatalogApp } from '@library/catalog'

const catalog = fakeService<CatalogApp>('catalog')
catalog.books({ id: 'b1' }).get.returns({ id: 'b1', title: 'Dune', copies: 2 })
catalog.books().get.fails(404, { code: 'NOT_FOUND' }) // any other id

const t = testApp(loansApp)
await t.as('member-1').loans.post({ bookId: 'b1' })
expect(catalog.books({ id: 'b1' }).get.calls).toHaveLength(1)
catalog.restore()
```

A route with no answer gets `501 FAKE_NOT_SET`, so a missing stub is easy to spot.

### Sagas

`runSaga` starts a saga in a test app and waits until it has finished. `faults` makes chosen steps
fail, to test the undo path:

```ts
import { runSaga } from 'temenos/testing'

const run = await runSaga(t, BorrowSaga, { memberId: 'm1', bookId: 'b1' }, {
  faults: { 'charge-deposit': 'fail' },
})
expect(run.status).toBe('compensated')
expect(run.log.map((l) => `${l.step} ${l.outcome}`)).toContain('reserve-copy undone')
```

`'error'` throws on every try (the retries run out, then the saga is undone), `'error-once'` only
on the first (the retry works), `'fail'` fails the step at once, `'undo-error'` makes the step's
undo throw (the saga stops as `failed`, for a person). In a system, pass `settle: system.settle` so
events the saga waits for are delivered.

### Two apps and a broker by hand

To test events between two services without `testSystem`, give both apps the same in-memory broker:

```ts include=snippets/microservices/microservices.test.ts#test
```

## Moving a module into its own service

Split when a module needs its own scaling, team or release pace, not before. `tmn extract` does
the mechanical part:

```bash
tmn extract loans --check   # what ties loans to the rest of the app
tmn extract loans           # services/loans, with the module and a data migration plan
```

`--check` lists what stands in the way: another module that imports the module's tables, or its
files other than `service` and `schema`, and a module that imports other modules. Change those
first: call the module through its service, or listen to its events. Then `tmn extract loans`
makes `services/loans` with the app's database, mounts the module there and copies its files.

The old module keeps working in the app until the cut-over. `services/loans/EXTRACTED.md` lists
the calls to change, the tables that move, and the steps for moving the rows. Run them yourself:
tmn never moves data. Remove the module from the app, and drop its tables in a later
migration, only when nothing reads them any more.

## Deploying the system

```bash
tmn build --all                    # every service, each into its own dist/ (--binary for executables)
tmn gen infra --target compose     # infra/compose.yml, one Dockerfile, database init scripts
cp infra/.env.example infra/.env   # fill in SERVICE_SECRET and the other secrets
docker compose -f infra/compose.yml --env-file infra/.env up --build
```

`tmn gen infra` reads the workspace and each service: its database, its migrations, Redis, and
the variables its env schema asks for. Each service gets a `<service>-migrate` job that runs its
migrations before it starts, and a health check on `/ready`. Each service on Postgres, MySQL or
MongoDB gets its own database and its own role on one server, with a password of its own
(`CATALOG_DB_PASSWORD`), and reaches no other service's database; the broker gets its own too.
Redis and NATS ask for a password (`REDIS_PASSWORD`, `NATS_PASSWORD`). A service image holds that
service and the shared packages only. Only the gateway gets a
port on the host when the system has one; the other services reach each other by name.
Secrets stay in `infra/.env`, which compose reads; compose refuses to start while a required
one is empty. Run it again after adding a service. A file you changed by hand is kept unless you
pass `--force`. See [the CLI guide](./cli.md#tmn-gen-infra).

For Kubernetes, `tmn gen infra --target k8s` writes the same system as manifests: each service
with its probes, autoscaler, disruption budget and migration Job, its own Secret (its database)
and the shared one (`SERVICE_SECRET`, the broker), and an Ingress to the gateway only, and NetworkPolicies so that only the
gateway is reachable from outside the system and each service reaches only DNS, the other services, its own stores and
public addresses. `deploy.sh` runs every migration before it rolls
out. `--target helm` writes the same as a Helm chart. See [Deploy to Kubernetes](./kubernetes.md).
