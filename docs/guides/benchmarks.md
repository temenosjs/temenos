# Benchmarks

What Temenos costs per request, measured against the two things it is built on: plain Bun and plain
Elysia. All of it can be rerun from the repository with one command.

The short answer: Temenos is slower than plain Bun and plain Elysia in every row, because it does
more on every request. On the machine below, the defaults cost about 20 microseconds of processor
time per request over plain Elysia on routes without a database, and 40 to 50 on routes with one
query. That is a large share of a handler that does almost nothing, and a small one of a request that
waits a few milliseconds for a database or another service.

## What is compared

The same five routes, with the same answers, written four times:

| Variant | What runs on each request |
|---|---|
| Plain Bun | `Bun.serve` routes and checks written by hand |
| Plain Elysia | Routing and schema validation |
| Temenos, no request log | Everything Temenos turns on by default, except the log line |
| Temenos, defaults | The same, with one JSON log line per request |

The defaults are the request context, a timeout, validation, error handling, security headers,
CSRF protection, a body limit, a rate limit and idempotency keys. The plain variants have none of
these. An app that needs them would add their cost there too, so read the difference as the price of
those features.

The database routes send the same Drizzle query over the same kind of connection pool in every variant.

## Requests per second

One process on one processor core. Higher is better. The bold number is the median of the rounds,
with the slowest and fastest round under it.

<!-- results:throughput -->

|  | Plain Bun | Plain Elysia | Temenos, no request log | Temenos, defaults |
| --- | ---: | ---: | ---: | ---: |
| Small JSON answer | **117,859**<br>104,245 to 130,224 | **116,366**<br>105,564 to 138,757 | **36,162**<br>35,302 to 36,450 | **31,898**<br>30,172 to 32,441 |
| Validated path and query | **107,381**<br>101,895 to 117,138 | **60,108**<br>55,337 to 68,661 | **30,265**<br>26,873 to 31,503 | **28,301**<br>26,375 to 28,386 |
| Validated JSON body | **82,051**<br>76,706 to 92,003 | **40,950**<br>38,403 to 41,749 | **27,076**<br>25,053 to 27,604 | **22,350**<br>15,303 to 23,304 |
| One row from Postgres | **16,910**<br>12,716 to 17,156 | **17,109**<br>16,397 to 17,229 | **10,292**<br>9,267 to 11,113 | **9,387**<br>8,226 to 9,959 |
| 20 rows from Postgres | **11,885**<br>11,725 to 12,586 | **10,505**<br>10,011 to 10,812 | **8,392**<br>7,274 to 9,364 | **7,448**<br>7,256 to 7,911 |

<!-- /results -->

## Processor time per request

The server's own processor time, in microseconds. Lower is better. The
difference between two columns is what the layer between them costs.

<!-- results:cpu -->

|  | Plain Bun | Plain Elysia | Temenos, no request log | Temenos, defaults |
| --- | ---: | ---: | ---: | ---: |
| Small JSON answer | 8.4 µs | 8.6 µs | 27.7 µs | 31.2 µs |
| Validated path and query | 9.2 µs | 16.5 µs | 32.9 µs | 35.4 µs |
| Validated JSON body | 12.2 µs | 24.3 µs | 36.9 µs | 44.8 µs |
| One row from Postgres | 59.4 µs | 58.6 µs | 97.1 µs | 106.5 µs |
| 20 rows from Postgres | 84.2 µs | 95.1 µs | 119.2 µs | 133.6 µs |

<!-- /results -->

## Response time

Median / 99th percentile, with the server's core completely busy. Lower is better. A server you run
at half its limit answers much faster than this.

<!-- results:latency -->

|  | Plain Bun | Plain Elysia | Temenos, no request log | Temenos, defaults |
| --- | ---: | ---: | ---: | ---: |
| Small JSON answer | 0.47 / 1.54 ms | 0.51 / 1.59 ms | 1.68 / 3.95 ms | 1.88 / 4.37 ms |
| Validated path and query | 0.53 / 1.66 ms | 1.01 / 2.94 ms | 1.98 / 5.82 ms | 2.12 / 6.02 ms |
| Validated JSON body | 0.74 / 1.94 ms | 1.49 / 3.36 ms | 2.15 / 6.77 ms | 2.46 / 8.21 ms |
| One row from Postgres | 3.62 / 8.26 ms | 3.51 / 9.61 ms | 5.09 / 16.74 ms | 5.68 / 21.71 ms |
| 20 rows from Postgres | 5.01 / 12.20 ms | 5.46 / 15.63 ms | 6.67 / 21.67 ms | 7.39 / 23.05 ms |

<!-- /results -->

## Start and memory

<!-- results:process -->

|  | Plain Bun | Plain Elysia | Temenos, no request log | Temenos, defaults |
| --- | ---: | ---: | ---: | ---: |
| Start to first answer | 39 ms | 94 ms | 240 ms | 232 ms |
| Memory after the load | 61 MB | 84 MB | 117 MB | 125 MB |

<!-- /results -->

## The machine

<!-- results:machine -->

- Date: 2026-12-23
- Machine: Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705
- Versions: Temenos 1.14.0 (af9560a), Bun 1.4.5, Elysia 1.4.32, Drizzle ORM 0.45.4, PostgreSQL 16.16
- Load: 64 connections, 5 rounds of 3 seconds each

<!-- /results -->

The server had one core to itself. The load generator ([wrk](https://github.com/wg/wrk)) and
PostgreSQL shared the others, on the same machine. This is a virtual machine in the cloud, where the
same run can differ by 10% or more from one minute to the next, so do not read much into small differences.

## What these numbers do not say

- **Not your app's speed.** Your queries, the network and the services you call decide that. To learn
  what one instance of your app takes, follow [Load and chaos testing](./load-testing.md).
- **Not the speed on your machine.** Compare columns, not the absolute numbers.
- **Only one core.** Bun runs your code on one core; run one instance per core to use more.
- **A fast database.** PostgreSQL is on the same machine and the rows are in memory. With a database
  across a network each request waits longer, but a waiting request costs no processor time.

Two details of the setup: the rate limit counts every request but is set too high to refuse any,
and the plain Elysia variant checks path ids as a string of digits, which was the faster of the two
ways that worked in the Elysia version used.

## Run them yourself

You need Linux with at least three cores, Bun, Docker, `wrk` and `taskset`.

```bash
git clone https://github.com/temenosjs/temenos && cd temenos
bun install
docker compose up -d --wait postgres
bun run bench
```

That takes about a minute and prints the results. `bun run bench --write` does the full run and
updates this page. The code of all variants is in `tools/benchmarks`; if you see something unfair in
it, open an issue.

## Related

- [Request lifecycle](./request-lifecycle.md): what happens around your handler
- [Limits](./limits.md): timeouts, body size and other defaults you can change
- [Logging](./logging.md): request log sampling, to pay for fewer log lines
- [Load and chaos testing](./load-testing.md): measure your own app
