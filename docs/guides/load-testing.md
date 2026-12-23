# Load and chaos testing

Before real traffic arrives, find out how many requests one instance takes and what your users see
when the database, the broker or an instance fails. This page is a recipe: a load test with k6, then
failures you cause on purpose, each with what Temenos JS does and which alert should fire.

Run it against a staging copy of production (the same instance sizes, database and broker), never
against production itself, with the [dashboard and alerts](./operations.md#dashboards-and-alerts)
installed so you watch what an on-call person would.

## Before you start

- Turn on metrics: `createApp({ ops: { metrics: true } })` and scrape every instance with Prometheus.
- Raise the rate limit for the test, or every request past 300 a minute from the load generator's
  address answers `429`: `createApp({ security: { rateLimit: { max: 100_000, per: '1m' } } })` in staging only.
- Seed enough data that queries do real work: a list over ten rows tells you nothing.

## Load

The `temenos` package ships a k6 script. Copy it, list the routes your users call most, and run it:

```bash
cp node_modules/temenos/ops/load/k6.js load.js
BASE_URL=https://staging.example.com TOKEN=$STAGING_TOKEN TARGET_RPS=200 HOLD=10m k6 run load.js
```

It ramps up to `TARGET_RPS` requests per second over a minute, holds for `HOLD`, and fails the run
when p95 is over 1 s or more than 5% of requests fail: the same limits the alerts page on. Raise
`TARGET_RPS` run by run until it fails; the last rate that passed, divided by the instance count, is
what one instance takes. Plan for half of it.

While it runs, watch the dashboard:

| Panel | Healthy | When it is not |
|---|---|---|
| p95 time | flat as the rate climbs | the database or a service you call is the limit: see the slowest routes |
| In flight, by instance | low and even | one instance far above the others: an uneven load balancer or a stuck instance |
| 5xx | near 0 | the logs' `request failed` lines say why |
| Consumer lag | near 0 | handlers are slower than messages arrive: raise `service.concurrency` with the pool, or add instances |
| Memory | flat after warm-up | steady growth is a leak: compare heap and resident memory |

Bun runs your code on one core. Run one instance per core rather than one big instance, and measure
again after you change the instance count.

## WebSockets

If browsers hold sockets open, test how many an instance holds and how fast channel messages reach
them. The `temenos` package ships a second script for that:

```bash
cp node_modules/temenos/ops/load/k6-ws.js load-ws.js
BASE_URLS=https://a.staging.example.com,https://b.staging.example.com TOKEN=$STAGING_TOKEN \
  WS_PATH=/loans/live CONNS=2000 HOLD=10m k6 run load-ws.js
```

It opens `CONNS` sockets over the instances, holds them, sends `MESSAGE` from each every `PING`
seconds and counts the channel messages they receive (`ws_channel_messages`). Publish to the
channel while it runs (the HTTP script, or your app's own traffic) and check that every socket got
every message: with `@temenosjs/redis` that holds whichever instance the socket is on. Turn the
route's `messageLimit` up or off for the test.

One k6 process holds a few thousand sockets per core before k6 itself is the limit: watch its CPU,
and run it from several machines for more. For reference, three instances with Redis on one
4-core machine (shared with Postgres, Redis and the load generator) held 20,000 sockets and
delivered 400,000 channel messages a second, none lost, p99 under 100 ms.

## Chaos

Cause one failure at a time, under a steady load from k6, and check each line of the table. The
commands are for Docker Compose (`postgres` and `nats` are the service names in your compose file);
on Kubernetes, `kubectl delete pod` and scaling a database to zero do the same.

| Failure | How to cause it | What Temenos JS does | What fires |
|---|---|---|---|
| An instance dies | `docker kill` one of several instances | On `SIGTERM` it finishes running requests first; on `SIGKILL` its requests fail, and events it had taken are delivered by another instance once their lease ends (60 s) | `TemenosInstanceDown`, and `TemenosRestarting` if it keeps dying |
| The database hangs | `docker compose pause postgres` | Requests that need it wait, then answer `408` at the request timeout (30 s); routes that do not need it keep answering. `/ready` answers `503` within 2 s, so the load balancer stops sending traffic. `/metrics` still answers, without the figures it reads from the database. Message handlers wait with the database, and a warning says so after 10 s | `TemenosSlowRequests`, `TemenosRequestsPilingUp` |
| The database is down | `docker compose stop postgres` | Requests that need it fail at once with `500`; `/ready` answers `503`; events emitted outside a transaction are delivered from memory; failed listeners are retried once it is back | `TemenosHighErrorRate`, and `TemenosMessagingPaused` while messages arrive |
| The broker is down | `docker compose stop nats` | Requests keep working: events wait in the outbox and go out, in order, once the broker is back | `TemenosOutboxBacklog` after 5 minutes |
| A handler keeps failing | deploy a listener that throws | Retries with a growing wait, then the dead-letter queue: `tmn dlq list`, `tmn dlq retry` | `TemenosMessagesRetrying`, `TemenosDeadLetters` |
| A service you call is slow | add latency with [Toxiproxy](https://github.com/Shopify/toxiproxy) between them | Each call gives up after its timeout (3 s by default), retries reads, and the circuit opens after repeated failures so callers fail fast | `TemenosSlowRequests` |

Then bring the failure back and check recovery: `/ready` turns `200`, lag returns to 0, and every
event emitted during the failure was delivered once (count the rows your listeners write, or check
`temenos_outbox_pending` is 0).

Write down what you saw next to this table for your own system: the numbers are the start of your
runbook.

## Related

- [Health, readiness and metrics](./operations.md)
- [Microservices: how much an instance takes at once](./microservices.md#how-much-an-instance-takes-at-once)
- [Graceful shutdown](./graceful-shutdown.md)
- [Deploy to production](./deployment.md)
