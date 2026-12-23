# Benchmarks

What Temenos JS costs per request, why, and what one instance takes with the features a production
app turns on. It is measured against the two things it is built on, plain Bun and plain Elysia, and
all of it can be rerun from the repository with one command.

- **With production features on, on one processor core:** about 21,600 requests per second for a small
  answer, 8,400 for a row from Postgres, and 3,600 for an insert in a transaction. Plain Bun with the
  same features written by hand takes 1.3 to 1.9 times as many, and plain Elysia 1.05 to 1.7 times.
- **With nothing else to do,** Temenos JS takes 27% of what plain Elysia does on a small answer,
  because it runs a login lookup, limits, headers and a log line around a handler that takes no time.

## With production features

Every variant does the same work on every request: a login with a JWT, a rate limit counted in Redis,
validation, security headers, a request id, a timeout, metrics for Prometheus, errors as JSON, and one
JSON log line.

Temenos JS has these built in or in a plugin. Bun and Elysia do not, so for them they are
[about 200 lines written by hand](https://github.com/temenosjs/temenos/blob/main/tools/benchmarks/apps/production/by-hand.ts),
made to be fast. Those lines leave out what Temenos JS still does here: CSRF protection, idempotency
keys, trace ids, warnings about slow queries, hiding secrets in logs, a graceful shutdown, and a
rate limit that keeps counting when Redis is down.

One process on one processor core:

<BenchmarkBars suite="production" metrics />

To turn this into your own load, multiply the processor time. A thousand requests a second that each
read a row need about 12% of one core with Temenos JS, and about 8% with plain Bun. The response times
are with that core completely busy; an instance that runs at half its limit answers faster.

::: details All numbers with production features

**Requests per second.** Higher is better. The bold number is the median of the rounds, with the
slowest and fastest round under it.

<!-- results:production-throughput -->

|  | Plain Bun, features by hand | Plain Elysia, features by hand | Temenos JS |
| --- | ---: | ---: | ---: |
| Small JSON answer | **37,638**<br>37,262 to 38,763 | **33,236**<br>32,362 to 34,384 | **21,633**<br>20,857 to 22,415 |
| One row, cached in Redis | **29,191**<br>28,327 to 30,046 | **26,818**<br>24,854 to 27,263 | **15,460**<br>13,873 to 16,118 |
| One row from Postgres | **11,832**<br>11,650 to 11,995 | **11,330**<br>9,043 to 11,837 | **8,377**<br>7,851 to 8,515 |
| 20 rows from Postgres | **9,442**<br>9,253 to 9,566 | **7,551**<br>6,323 to 8,107 | **7,172**<br>6,701 to 7,310 |
| Insert in a transaction | **6,223**<br>5,370 to 6,508 | **4,810**<br>4,614 to 5,058 | **3,625**<br>3,437 to 3,884 |

<!-- /results -->

**Processor time per request.** Lower is better. The difference between two columns is what one costs
over the other.

<!-- results:production-cpu -->

|  | Plain Bun, features by hand | Plain Elysia, features by hand | Temenos JS |
| --- | ---: | ---: | ---: |
| Small JSON answer | 26.5 µs | 30.1 µs | 46.3 µs |
| One row, cached in Redis | 34.2 µs | 37.3 µs | 64.0 µs |
| One row from Postgres | 84.5 µs | 88.0 µs | 118.7 µs |
| 20 rows from Postgres | 105.9 µs | 131.7 µs | 139.3 µs |
| Insert in a transaction | 159.2 µs | 203.4 µs | 275.0 µs |

<!-- /results -->

**Response time,** median / 99th percentile. Lower is better.

<!-- results:production-latency -->

|  | Plain Bun, features by hand | Plain Elysia, features by hand | Temenos JS |
| --- | ---: | ---: | ---: |
| Small JSON answer | 1.64 / 3.57 ms | 1.87 / 4.03 ms | 2.74 / 8.06 ms |
| One row, cached in Redis | 2.10 / 4.37 ms | 2.25 / 4.88 ms | 3.75 / 10.82 ms |
| One row from Postgres | 5.03 / 13.87 ms | 5.13 / 14.35 ms | 6.76 / 19.89 ms |
| 20 rows from Postgres | 6.36 / 15.86 ms | 7.60 / 20.12 ms | 7.87 / 24.60 ms |
| Insert in a transaction | 9.33 / 21.77 ms | 11.64 / 30.67 ms | 15.51 / 38.70 ms |

<!-- /results -->

**Start and memory.**

<!-- results:production-process -->

|  | Plain Bun, features by hand | Plain Elysia, features by hand | Temenos JS |
| --- | ---: | ---: | ---: |
| Start to first answer | 48 ms | 108 ms | 256 ms |
| Memory after the load | 70 MB | 93 MB | 128 MB |

<!-- /results -->

:::

## With nothing else on

The same kind of routes, without login, Redis or metrics. Plain Bun and plain Elysia do only routing
and validation here. Temenos JS runs with its defaults, so this shows the price of the defaults, not of
the same work done slower.

<BenchmarkBars suite="basics" metrics />

::: details All numbers with nothing else on

**Requests per second.** The column without the request log shows what one log line per request costs.

<!-- results:basics-throughput -->

|  | Plain Bun | Plain Elysia | Temenos JS, no request log | Temenos JS, defaults |
| --- | ---: | ---: | ---: | ---: |
| Small JSON answer | **117,859**<br>104,245 to 130,224 | **116,366**<br>105,564 to 138,757 | **36,162**<br>35,302 to 36,450 | **31,898**<br>30,172 to 32,441 |
| Validated path and query | **107,381**<br>101,895 to 117,138 | **60,108**<br>55,337 to 68,661 | **30,265**<br>26,873 to 31,503 | **28,301**<br>26,375 to 28,386 |
| Validated JSON body | **82,051**<br>76,706 to 92,003 | **40,950**<br>38,403 to 41,749 | **27,076**<br>25,053 to 27,604 | **22,350**<br>15,303 to 23,304 |
| One row from Postgres | **16,910**<br>12,716 to 17,156 | **17,109**<br>16,397 to 17,229 | **10,292**<br>9,267 to 11,113 | **9,387**<br>8,226 to 9,959 |
| 20 rows from Postgres | **11,885**<br>11,725 to 12,586 | **10,505**<br>10,011 to 10,812 | **8,392**<br>7,274 to 9,364 | **7,448**<br>7,256 to 7,911 |

<!-- /results -->

**Processor time per request.**

<!-- results:basics-cpu -->

|  | Plain Bun | Plain Elysia | Temenos JS, no request log | Temenos JS, defaults |
| --- | ---: | ---: | ---: | ---: |
| Small JSON answer | 8.4 µs | 8.6 µs | 27.7 µs | 31.2 µs |
| Validated path and query | 9.2 µs | 16.5 µs | 32.9 µs | 35.4 µs |
| Validated JSON body | 12.2 µs | 24.3 µs | 36.9 µs | 44.8 µs |
| One row from Postgres | 59.4 µs | 58.6 µs | 97.1 µs | 106.5 µs |
| 20 rows from Postgres | 84.2 µs | 95.1 µs | 119.2 µs | 133.6 µs |

<!-- /results -->

:::

## Why the numbers come out this way

A plain server reads the request, runs your handler and writes the answer, in about 8 microseconds.
Temenos JS does more around the handler, and each part takes a few microseconds. This builds
`createApp()` up one part at a time, on the route with the small answer:

<BenchmarkParts />

::: details The same as a table

<!-- results:parts -->

|  | Adds | Total so far |
| --- | ---: | ---: |
| Plain Elysia |  | 8.3 µs |
| Request context | 3.2 µs | 11.4 µs |
| Timeout and response defaults | 1.1 µs | 12.6 µs |
| Validation defaults, user lookup, error handling | 2.8 µs | 15.4 µs |
| Security headers, CSRF, body limit | 5.3 µs | 20.7 µs |
| Idempotency keys, tracing, plugins, health routes | 4.3 µs | 25.0 µs |
| Rate limit | 2.8 µs | 27.7 µs |
| Request log line | 3.2 µs | 30.9 µs |

<!-- /results -->

:::

What the parts are for:

| Part | What you get |
|---|---|
| Request context | `currentUser()`, the request id and the open transaction in any function, without passing them along |
| Timeout and response defaults | A handler that hangs answers `503`; a created row answers `201` |
| Validation defaults, user lookup, error handling | Input checks with safe defaults, the login, and one JSON shape for every error |
| Security headers, CSRF, body limit | Protection that is on before you think of it |
| Idempotency keys, tracing, plugins, health routes | Safe retries of a `POST`, trace ids, `/health` and `/ready` |
| Rate limit | One client cannot use up the instance |
| Request log line | You can see what happened |

No part is most of it, so there is no one thing to switch off. The log line is the easiest to pay less
for: [sample it](./logging.md) on busy routes.

A route with a query costs more, because Drizzle builds the query and the driver reads the answer.
That part is the same for everyone:

<!-- results:parts-query -->

|  | Adds | Total so far |
| --- | ---: | ---: |
| Plain Elysia |  | 58.1 µs |
| Request context | 1.2 µs | 59.3 µs |
| Every other default, except the log line | 23.1 µs | 82.4 µs |
| `database()`: joining transactions, watching for slow queries | 6.2 µs | 88.6 µs |

<!-- /results -->

Three things follow from this:

- **The gap closes as the work grows.** Plain Elysia is 3.6 times as fast for a small answer with
  nothing else on, 1.4 times for 20 rows, and 1.05 times for 20 rows once both have the production
  features.
- **More than half of the cost comes back when you add the features yourself.** A small answer takes plain
  Elysia 8.6 µs, and 30.1 µs with the features written by hand.
- **Your users wait for the database, not for this.** A query to a database on another machine takes
  a millisecond or more. With the production features on, Temenos JS uses 0.01 to 0.12 milliseconds more
  processor time per request than the others.

Where Temenos JS is furthest behind is the insert in a transaction and the value cached in Redis.

## The machine

<!-- results:machine -->

- Date: 2026-12-23
- Machine: Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705
- Versions: Temenos JS 1.14.0 (af9560a), Bun 1.4.5, Elysia 1.4.32, Drizzle ORM 0.45.4, PostgreSQL 16.16, Redis 7.0.15
- Load: 64 connections, 5 rounds of 3 seconds each

<!-- /results -->

The server had one core to itself. The load generator ([wrk](https://github.com/wg/wrk)), PostgreSQL
and Redis shared the others, on the same machine. This is a virtual machine in the cloud, where the
same run can differ by 10% or more from one minute to the next, so do not read much into small
differences.

## What these numbers do not say

- **Not your app's speed.** Your queries, the network and the services you call decide that. To learn
  what one instance of your app takes, follow [Load and chaos testing](./load-testing.md).
- **Not the speed on your machine.** Compare columns, not the absolute numbers.
- **Only one core.** Bun runs your code on one core; run one instance per core to use more, until the
  database is the limit.
- **A close and fast database.** PostgreSQL is on the same machine and the rows are in memory. Across
  a network each request waits longer, but waiting costs almost no processor time.

Three details of the setup: the rate limit counts every request but is set too high to refuse any; the
login token is the same on every request, and both sides remember a token that verified for 30 seconds;
and the plain Elysia variants check path ids as a string of digits, which was the faster of the two
ways that worked in the Elysia version used.

## Run them yourself

You need Linux with at least three cores, Bun, Docker, `wrk` and `taskset`.

```bash
git clone https://github.com/temenosjs/temenos && cd temenos
bun install
docker compose up -d --wait postgres redis
bun run bench
```

That takes about three minutes and prints the results. `bun run bench --write` does the full run and
updates this page. The code of all variants is in `tools/benchmarks`; if you see something unfair in
it, open an issue.

## Related

- [Request lifecycle](./request-lifecycle.md): what happens around your handler
- [Limits](./limits.md): timeouts, body size and other defaults you can change
- [Logging](./logging.md): request log sampling, to pay for fewer log lines
- [Load and chaos testing](./load-testing.md): measure your own app
