# Benchmarks

What Temenos JS costs per request, why, and what one instance takes with the features a production
app turns on. It is measured against the two things it is built on, plain Bun and plain Elysia, and
against Express, Fastify, Hono, Koa and NestJS. All of it can be rerun from the repository with one command.

- **With production features on,** Temenos JS takes about 13,000 requests per second for a row from Postgres on
  one processor core. That is 1.8 times Fastify, 2.0 times Express and 2.8 times NestJS.
- **With nothing else on,** others are faster on a small answer. Fastify and Hono take 1.3 to 1.4 times as many,
  and plain Bun and plain Elysia 3.5 times, because Temenos JS keeps its defaults on: a login lookup, limits,
  headers and a log line.
- **The runtime matters.** Temenos JS runs on Bun; Express, Fastify, Koa and NestJS run on Node.js.

## With production features

Every variant does the same work on every request: a login with a JWT, a rate limit counted in Redis,
validation, security headers, a request id, metrics for Prometheus, errors as JSON, and one JSON log
line.

- **Temenos JS** has these built in or in a plugin.
- **Express, Fastify, Hono, Koa and NestJS** get them from the packages most people use with them, such as
  Helmet, Pino and `prom-client`. [Which ones](#what-each-one-runs-with) is listed below.
- **Plain Bun and plain Elysia** get
  [about 200 lines written by hand](https://github.com/temenosjs/temenos/blob/main/tools/benchmarks/apps/production/by-hand.ts),
  made to be fast. They show what is left when nothing is general.

One process on one processor core. Pick a route:

<BenchmarkBars suite="production" route="book" metrics />

What to read from it:

- **For a row from Postgres, Temenos JS takes about 13,000 requests per second.** That is 1.8 times Fastify,
  2.0 times Express and 2.8 times NestJS.
- **It is not ahead of code written by hand.** Plain Bun and plain Elysia with the same features take 1.5 to 1.7
  times as many requests for a small answer, and 1.1 to 1.2 times as many for a row cached in Redis. For the
  rows from Postgres they are level with Temenos JS, whose Drizzle plugin builds queries faster.
- **With a new login on every request, the lead is smallest.** Temenos JS is 1.1 times Fastify, and 1.4 times
  Express. It gains less there, because it cannot remember the login.
- **A good part of the lead comes from Bun.** Hono runs the same code on both, and takes 1.4 to 2.1 times as
  many requests on Bun as on Node.js.

Temenos JS also does things here that the others leave out: CSRF protection, idempotency keys, trace ids,
a timeout for every handler, warnings about slow queries, hiding secrets in logs, and a rate limit that
keeps counting when Redis is down.

::: details All numbers with production features

The fastest on the first route is at the top.

**Requests per second,** the median of the rounds. Higher is better.

<!-- results:production-throughput -->

|  | Small JSON answer | Small answer, a new login each time | One row, cached in Redis | One row from Postgres | 20 rows from Postgres | Insert in a transaction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain Bun, by hand (Bun) | 47,541 | 25,128 | 32,386 | 12,425 | 10,518 | 6,273 |
| Plain Elysia, by hand (Bun) | 41,832 | 23,044 | 30,283 | 12,246 | 9,726 | 5,421 |
| Temenos JS (Bun) | 28,445 | 15,671 | 27,781 | 13,185 | 10,467 | 5,616 |
| Fastify (Node.js) | 16,783 | 14,163 | 13,248 | 7,256 | 5,940 | 2,399 |
| Hono (Bun) | 13,650 | 12,988 | 11,085 | 7,372 | 6,009 | 3,461 |
| Koa (Node.js) | 12,905 | 12,567 | 9,698 | 6,126 | 5,670 | 2,135 |
| Express (Node.js) | 11,704 | 11,449 | 11,238 | 6,440 | 5,713 | 2,019 |
| NestJS (Node.js) | 10,774 | 10,135 | 7,618 | 4,680 | 4,206 | 1,785 |
| NestJS with Fastify (Node.js) | 9,823 | 9,948 | 6,972 | 5,024 | 4,108 | 1,689 |
| Hono (Node.js) | 7,246 | 7,500 | 8,052 | 3,843 | 3,499 | 1,647 |

<!-- /results -->

**The slowest and the fastest round,** in requests per second.

<!-- results:production-range -->

|  | Small JSON answer | Small answer, a new login each time | One row, cached in Redis | One row from Postgres | 20 rows from Postgres | Insert in a transaction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain Bun, by hand (Bun) | 46,047 to 48,930 | 20,781 to 29,958 | 30,376 to 33,146 | 11,910 to 14,606 | 9,204 to 11,240 | 5,606 to 7,080 |
| Plain Elysia, by hand (Bun) | 38,010 to 45,685 | 22,622 to 28,049 | 29,164 to 32,483 | 11,149 to 13,582 | 8,353 to 10,295 | 4,820 to 6,249 |
| Temenos JS (Bun) | 27,596 to 33,989 | 14,700 to 21,460 | 24,263 to 29,080 | 12,553 to 14,580 | 9,108 to 11,735 | 4,347 to 6,481 |
| Fastify (Node.js) | 15,710 to 17,324 | 13,474 to 14,753 | 12,173 to 13,682 | 7,145 to 7,884 | 5,565 to 6,656 | 1,877 to 2,466 |
| Hono (Bun) | 12,476 to 13,942 | 12,473 to 13,677 | 10,957 to 12,208 | 7,086 to 7,644 | 5,785 to 6,317 | 2,953 to 3,760 |
| Koa (Node.js) | 11,496 to 14,312 | 11,993 to 13,512 | 9,401 to 11,666 | 5,284 to 7,225 | 5,102 to 6,430 | 1,185 to 2,424 |
| Express (Node.js) | 10,649 to 12,531 | 11,156 to 12,219 | 10,596 to 12,082 | 5,380 to 6,818 | 5,148 to 5,794 | 1,722 to 2,243 |
| NestJS (Node.js) | 10,494 to 11,495 | 8,158 to 11,062 | 5,783 to 8,384 | 4,591 to 5,714 | 3,690 to 4,611 | 1,724 to 1,854 |
| NestJS with Fastify (Node.js) | 8,251 to 10,209 | 8,201 to 10,377 | 5,611 to 7,735 | 4,993 to 5,382 | 4,016 to 4,739 | 1,571 to 1,822 |
| Hono (Node.js) | 7,148 to 8,136 | 7,048 to 7,782 | 7,463 to 8,448 | 3,810 to 4,055 | 1,796 to 4,715 | 1,145 to 1,777 |

<!-- /results -->

**Processor time per request.** Lower is better.

<!-- results:production-cpu -->

|  | Small JSON answer | Small answer, a new login each time | One row, cached in Redis | One row from Postgres | 20 rows from Postgres | Insert in a transaction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain Bun, by hand (Bun) | 20.8 µs | 40.3 µs | 30.8 µs | 80.6 µs | 94.6 µs | 158.2 µs |
| Plain Elysia, by hand (Bun) | 23.9 µs | 43.7 µs | 33.0 µs | 81.6 µs | 102.7 µs | 183.6 µs |
| Temenos JS (Bun) | 32.0 µs | 62.1 µs | 32.9 µs | 72.2 µs | 92.0 µs | 177.5 µs |
| Fastify (Node.js) | 57.4 µs | 71.4 µs | 75.5 µs | 137.3 µs | 167.7 µs | 416.9 µs |
| Hono (Bun) | 73.1 µs | 77.7 µs | 90.3 µs | 135.7 µs | 166.6 µs | 287.0 µs |
| Koa (Node.js) | 77.7 µs | 80.6 µs | 103.3 µs | 158.3 µs | 172.4 µs | 465.3 µs |
| Express (Node.js) | 85.0 µs | 86.3 µs | 89.1 µs | 154.6 µs | 173.6 µs | 492.5 µs |
| NestJS (Node.js) | 93.1 µs | 94.8 µs | 131.0 µs | 213.9 µs | 238.4 µs | 561.3 µs |
| NestJS with Fastify (Node.js) | 101.6 µs | 101.5 µs | 143.0 µs | 196.7 µs | 242.8 µs | 589.6 µs |
| Hono (Node.js) | 135.9 µs | 132.4 µs | 120.2 µs | 258.5 µs | 282.8 µs | 606.2 µs |

<!-- /results -->

**Response time** with the core completely busy, median / 99th percentile. Lower is better.

<!-- results:production-latency -->

|  | Small JSON answer | Small answer, a new login each time | One row, cached in Redis | One row from Postgres | 20 rows from Postgres | Insert in a transaction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain Bun, by hand (Bun) | 1.3 / 2.8 ms | 2.4 / 5.9 ms | 1.9 / 4.2 ms | 5.0 / 10.2 ms | 5.6 / 15.1 ms | 9.5 / 23.3 ms |
| Plain Elysia, by hand (Bun) | 1.4 / 3.4 ms | 2.5 / 6.1 ms | 2.0 / 4.2 ms | 5.0 / 11.2 ms | 6.3 / 15.8 ms | 11.1 / 25.5 ms |
| Temenos JS (Bun) | 2.1 / 5.7 ms | 3.9 / 9.2 ms | 2.2 / 6.1 ms | 4.5 / 12.2 ms | 5.7 / 18.9 ms | 9.4 / 28.7 ms |
| Fastify (Node.js) | 3.3 / 19.4 ms | 3.9 / 24.3 ms | 4.1 / 22.6 ms | 7.9 / 40.3 ms | 10.0 / 45.9 ms | 25.2 / 63.1 ms |
| Hono (Bun) | 4.3 / 9.7 ms | 4.5 / 11.0 ms | 5.3 / 13.6 ms | 8.0 / 18.4 ms | 9.9 / 23.8 ms | 17.7 / 32.1 ms |
| Koa (Node.js) | 4.2 / 23.7 ms | 4.4 / 22.1 ms | 5.4 / 27.0 ms | 9.3 / 47.4 ms | 10.4 / 42.2 ms | 28.9 / 70.8 ms |
| Express (Node.js) | 5.1 / 14.8 ms | 5.2 / 14.2 ms | 5.1 / 15.2 ms | 9.1 / 50.4 ms | 10.5 / 37.2 ms | 29.7 / 64.2 ms |
| NestJS (Node.js) | 5.4 / 12.4 ms | 5.7 / 22.0 ms | 7.3 / 19.3 ms | 11.9 / 46.1 ms | 13.6 / 51.2 ms | 34.5 / 62.2 ms |
| NestJS with Fastify (Node.js) | 5.8 / 29.0 ms | 5.8 / 21.2 ms | 7.6 / 31.6 ms | 11.6 / 47.7 ms | 14.0 / 69.5 ms | 35.5 / 98.5 ms |
| Hono (Node.js) | 7.7 / 45.8 ms | 7.8 / 17.7 ms | 6.7 / 55.2 ms | 15.6 / 53.2 ms | 16.9 / 70.7 ms | 37.1 / 140.5 ms |

<!-- /results -->

**Start and memory.**

<!-- results:production-process -->

|  | Start to first answer | Memory after the load |
| --- | ---: | ---: |
| Plain Bun, by hand (Bun) | 38 ms | 79 MB |
| Plain Elysia, by hand (Bun) | 79 ms | 96 MB |
| Temenos JS (Bun) | 202 ms | 135 MB |
| Fastify (Node.js) | 360 ms | 270 MB |
| Hono (Bun) | 135 ms | 101 MB |
| Koa (Node.js) | 309 ms | 250 MB |
| Express (Node.js) | 291 ms | 215 MB |
| NestJS (Node.js) | 637 ms | 281 MB |
| NestJS with Fastify (Node.js) | 609 ms | 298 MB |
| Hono (Node.js) | 254 ms | 311 MB |

<!-- /results -->

:::

## With nothing else on

The same kind of routes, without login, Redis, logs or metrics. The others do only routing and
validation here. Temenos JS runs with its defaults, so this shows the price of the defaults, not of the
same work done slower. The variant without the request log shows what one log line per request costs.

<BenchmarkBars suite="basics" metrics />

What to read from it:

- **For small requests, Temenos JS is in the middle.** Plain Bun, plain Elysia and Hono on Bun answer a small
  request 3.2 to 3.6 times as fast. Fastify and Hono on Node.js are 1.3 to 1.4 times as fast. NestJS on Fastify is
  level, and Koa, Express and NestJS on Express are slower.
- **With a query, the order changes.** For one row, Temenos JS takes 1.3 times as many requests as Fastify,
  1.6 times as many as Express and 1.9 times as many as NestJS. Plain Bun, plain Elysia and Hono on Bun are
  still 1.2 to 1.4 times as fast as Temenos JS.
- **One row costs Temenos JS slightly less with the production features on.** The answers of the rate limit come back
  from Redis in groups, so the queries behind them are sent together. That happens only under full load.

::: details All numbers with nothing else on

**Requests per second,** the median of the rounds. Higher is better.

<!-- results:basics-throughput -->

|  | Small JSON answer | Validated path and query | Validated JSON body | One row from Postgres | 20 rows from Postgres |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain Bun (Bun) | 143,955 | 124,898 | 96,688 | 18,335 | 13,166 |
| Plain Elysia (Bun) | 140,102 | 56,203 | 40,433 | 17,058 | 9,931 |
| Hono (Bun) | 130,018 | 58,923 | 50,667 | 15,686 | 11,400 |
| Hono (Node.js) | 55,391 | 33,676 | 28,930 | 8,186 | 6,690 |
| Fastify (Node.js) | 53,908 | 42,890 | 33,754 | 10,080 | 7,806 |
| Temenos JS, no request log (Bun) | 42,077 | 37,807 | 32,729 | 14,255 | 11,805 |
| Temenos JS, defaults (Bun) | 40,494 | 34,431 | 29,345 | 13,198 | 9,235 |
| NestJS with Fastify (Node.js) | 40,079 | 27,538 | 22,565 | 7,041 | 6,236 |
| Express (Node.js) | 36,529 | 31,088 | 23,490 | 8,191 | 6,650 |
| Koa (Node.js) | 34,715 | 27,153 | 22,306 | 8,159 | 6,123 |
| NestJS (Node.js) | 29,578 | 19,496 | 17,487 | 7,056 | 5,759 |

<!-- /results -->

**The slowest and the fastest round,** in requests per second.

<!-- results:basics-range -->

|  | Small JSON answer | Validated path and query | Validated JSON body | One row from Postgres | 20 rows from Postgres |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain Bun (Bun) | 92,054 to 153,929 | 109,370 to 155,729 | 64,844 to 110,568 | 15,862 to 18,880 | 12,447 to 14,978 |
| Plain Elysia (Bun) | 132,267 to 150,251 | 29,423 to 64,550 | 29,467 to 43,364 | 16,802 to 17,433 | 8,710 to 11,504 |
| Hono (Bun) | 99,067 to 150,949 | 51,142 to 61,854 | 48,658 to 58,390 | 14,408 to 17,337 | 9,576 to 13,291 |
| Hono (Node.js) | 52,988 to 58,502 | 24,202 to 34,424 | 22,498 to 32,047 | 7,424 to 9,519 | 6,219 to 8,822 |
| Fastify (Node.js) | 50,482 to 61,573 | 41,495 to 56,146 | 31,678 to 38,847 | 8,583 to 10,567 | 7,325 to 9,261 |
| Temenos JS, no request log (Bun) | 34,453 to 44,310 | 33,201 to 39,929 | 29,882 to 34,761 | 11,704 to 15,483 | 8,962 to 12,612 |
| Temenos JS, defaults (Bun) | 30,028 to 42,475 | 26,739 to 35,844 | 22,142 to 32,692 | 10,293 to 14,206 | 7,201 to 10,507 |
| NestJS with Fastify (Node.js) | 36,797 to 47,489 | 23,685 to 29,169 | 18,312 to 22,913 | 6,630 to 9,611 | 5,556 to 6,780 |
| Express (Node.js) | 35,822 to 36,656 | 29,505 to 33,745 | 19,467 to 25,101 | 7,592 to 8,927 | 3,578 to 7,591 |
| Koa (Node.js) | 31,638 to 35,566 | 19,660 to 29,715 | 21,078 to 25,084 | 6,803 to 9,455 | 5,076 to 8,237 |
| NestJS (Node.js) | 26,525 to 31,114 | 14,388 to 20,113 | 16,283 to 17,790 | 6,541 to 7,351 | 4,578 to 6,311 |

<!-- /results -->

**Processor time per request.** Lower is better.

<!-- results:basics-cpu -->

|  | Small JSON answer | Validated path and query | Validated JSON body | One row from Postgres | 20 rows from Postgres |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain Bun (Bun) | 7.0 µs | 8.0 µs | 10.3 µs | 54.5 µs | 76.0 µs |
| Plain Elysia (Bun) | 7.1 µs | 17.8 µs | 24.7 µs | 58.7 µs | 100.7 µs |
| Hono (Bun) | 7.7 µs | 17.0 µs | 19.7 µs | 63.6 µs | 87.6 µs |
| Hono (Node.js) | 18.1 µs | 29.7 µs | 34.6 µs | 121.9 µs | 148.4 µs |
| Fastify (Node.js) | 18.6 µs | 23.1 µs | 29.6 µs | 99.2 µs | 128.3 µs |
| Temenos JS, no request log (Bun) | 23.7 µs | 26.5 µs | 30.5 µs | 70.1 µs | 84.8 µs |
| Temenos JS, defaults (Bun) | 24.6 µs | 29.0 µs | 34.1 µs | 75.8 µs | 108.4 µs |
| NestJS with Fastify (Node.js) | 24.9 µs | 36.2 µs | 44.3 µs | 142.0 µs | 160.3 µs |
| Express (Node.js) | 27.4 µs | 32.2 µs | 42.6 µs | 121.5 µs | 150.7 µs |
| Koa (Node.js) | 28.9 µs | 36.9 µs | 44.9 µs | 121.9 µs | 163.3 µs |
| NestJS (Node.js) | 33.7 µs | 51.3 µs | 57.3 µs | 141.4 µs | 173.8 µs |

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
| Plain Elysia |  | 8.1 µs |
| Request context | 3.9 µs | 12.0 µs |
| Timeout and response defaults | 1.7 µs | 13.7 µs |
| Validation defaults, user lookup, error handling | 1.6 µs | 15.3 µs |
| Security headers, CSRF, body limit | 2.3 µs | 17.6 µs |
| Idempotency keys, tracing, plugins, health routes | 4.1 µs | 21.7 µs |
| Rate limit | 4.3 µs | 26.0 µs |
| Request log line | 5.6 µs | 31.6 µs |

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

These are medians of three rounds from a slower hour of the machine, so compare the steps with each other:
the whole request took 24.6 µs in the run above.

Three things follow from this:

- **The gap closes as the work grows.** With nothing else on, plain Elysia is 3.5 times as fast for a small
  answer, and 1.1 times for 20 rows. With the production features on, the rows are level.
- **Most of the cost comes back when you add the features yourself.** A small answer takes plain Elysia
  7.1 µs, and 23.9 µs with the features written by hand. Temenos JS takes 32.0 µs.
- **Your users wait for the database, not for this.** A query to a database on another machine takes
  a millisecond or more, and all of these frameworks take less processor time than that for a request.

## The machine

<!-- results:machine -->

- Date: 2026-12-23
- Machine: Intel(R) Xeon(R) Processor @ 2.30GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705
- Versions: Temenos JS 1.15.1 + unreleased changes (1b7fd0b), Bun 1.5.0, Node.js 26.15.1, Elysia 1.4.32, Hono 5.0.5, Fastify 5.12.10, Koa 3.3.1, Express 5.3.0, NestJS 12.7.6, Drizzle ORM 0.45.4, PostgreSQL 16.16, Redis 7.0.15
- Load: 64 connections, 5 rounds of 3 seconds each

<!-- /results -->

The server had one core to itself. The load generator ([wrk](https://github.com/wg/wrk)), PostgreSQL
and Redis shared the others, on the same machine. This is a virtual machine in the cloud, where the
same run can differ by 10% or more from one minute to the next, so do not read much into small
differences.

## What each one runs with

Express, Fastify, Koa and NestJS run on Node.js, Temenos JS and Elysia on Bun, and Hono on both. So a
difference between two of them is the difference of the framework, its runtime and its packages
together. The two Hono variants show what the runtime alone changes.

| | Login | Rate limit | Validation | Logs |
|---|---|---|---|---|
| Temenos JS | `@temenosjs/jwt` | built in, with `@temenosjs/redis` | built in | built in |
| Express | `jsonwebtoken` | `express-rate-limit` | Zod | `pino-http` |
| Fastify | `@fastify/jwt` | `@fastify/rate-limit` | JSON Schema | built in (Pino) |
| Hono | `hono/jwt` | `hono-rate-limiter` | Zod | `hono-pino` |
| Koa | `koa-jwt` | `koa-ratelimit` | Zod | `koa-pino-logger` |
| NestJS | `@nestjs/jwt` | `@nestjs/throttler` | `class-validator` | `nestjs-pino` |

All of them use Drizzle for the same queries, a pool of ten connections, and `prom-client` for metrics.
Temenos JS has its own metrics, and its Drizzle plugin makes Drizzle build the text of a query faster. Security headers come from Helmet, or from Hono's own middleware.

Choices that could change a result:

- **NestJS runs twice,** on Express (its default) and on Fastify.
- **Settings that make the others faster are on:** Postgres.js instead of `pg`, commands to Redis sent
  together, log lines written together, no `ETag`, a login key that is made once and not on every
  request, and Fastify's cache of verified tokens.
- **Temenos JS remembers a token that verified for 30 seconds,** and so do the variants by hand and
  Fastify. The others verify it on every request. The route "a new login each time" sends 20,000 different
  tokens, so remembering does not help anyone.
- **Every process is loaded for eight seconds before the first measurement,** because Node keeps getting
  faster for about that long.
- **One core** is also what a small container has. Node uses extra threads to clean up memory, and they
  share that core here.
- AdonisJS is not here: it brings its own ORM, so the queries would not be the same.

## What these numbers do not say

- **Not your app's speed.** Your queries, the network and the services you call decide that. To learn
  what one instance of your app takes, follow [Load and chaos testing](./load-testing.md).
- **Not the speed on your machine.** Compare columns, not the absolute numbers.
- **Only one core.** Bun runs your code on one core; run one instance per core to use more, until the
  database is the limit.
- **A close and fast database.** PostgreSQL is on the same machine and the rows are in memory. Across
  a network each request waits longer, but waiting costs almost no processor time.

Two details of the setup: the rate limit counts every request but is set too high to refuse any, and
the plain Elysia variants check path ids as a string of digits, which was the faster of the two ways that
worked in the Elysia version used.

## Run them yourself

You need Linux with at least three cores, Bun, Node.js, Docker, `wrk` and `taskset`.

```bash
git clone https://github.com/temenosjs/temenos && cd temenos
bun install
docker compose up -d --wait postgres redis
bun run bench
```

That takes about 15 minutes and prints the results. `bun run bench --write` does the full run in a bit
over an hour and updates this page. The code of all variants is in
[`tools/benchmarks`](https://github.com/temenosjs/temenos/tree/main/tools/benchmarks). If one of them can
be made faster without doing less, open an issue or a pull request.

## Related

- [Request lifecycle](./request-lifecycle.md): what happens around your handler
- [Limits](./limits.md): timeouts, body size and other defaults you can change
- [Logging](./logging.md): request log sampling, to pay for fewer log lines
- [Load and chaos testing](./load-testing.md): measure your own app
