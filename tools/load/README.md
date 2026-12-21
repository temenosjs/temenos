# Load test harness

Not published. A library app (`app.ts`: books over Postgres with Drizzle, JWT login, Redis for
realtime, a WebSocket route and an SSE stream on one channel, metrics on) and the scripts that load
it. Runs on the repository's source (see `tsconfig.json`).

| File | Does |
|---|---|
| `app.ts` | The app. `PORT`, `DATABASE_URL`, `REDIS_URL`, `DB_POOL`, `LOG_LEVEL`, `JWT_SECRET` |
| `seed.ts` | Creates `books` with 10,000 rows and prints a member token |
| `k6-http.js` | HTTP at a constant rate (`RATE`, `HOLD`) over `BASE_URLS`: list, filter, view, health |
| `k6-ws.js` | Sockets with k6 (`CONNS`, `RAMP`, `HOLD`, `PUB_RPS`): delivery and ping times |
| `ws-client.ts` | Sockets with Bun, for more than k6 holds (`CONNS`, `HOLD`, `PUB_RPS`, `OPEN_RATE`, `OFFSET`) |
| `sse-replay.ts` | SSE clients that hop instances with `Last-Event-ID`; checks no gap and no duplicate |
| `bench.ts` | The framework's own cost per request, in process, per route kind (`taskset -c 0 bun bench.ts <scenario> \| cat`); with `PORT` it serves the same app for wrk |
| `ws-replay.ts` | The same for sockets with `?lastEventId=` (`GAP_MS`), counting `{ resync: true }`; `STALLED` sockets that never read (`PAD` bytes per message) |
| `ws-bench.ts` | The server's cost per socket message against `bench.ts` on a port (`CONNS`, `WINDOW` in flight, `N`; `SERVER_PID` for CPU per message) |

## Run

```sh
redis-server --daemonize yes --save '' --maxclients 50000
# Postgres on 127.0.0.1:15429 (docker compose up -d postgres), then:
psql -h 127.0.0.1 -p 15429 -U temenos -d postgres -c 'create database temenos_load'
bun run build            # once, for the workspace links
cd tools/load
TOKEN=$(bun seed.ts)
for p in 3101 3102 3103; do PORT=$p bun app.ts | cat > /tmp/app$p.log & done   # logs into a pipe
B=http://127.0.0.1:3101,http://127.0.0.1:3102,http://127.0.0.1:3103

BASE_URLS=$B TOKEN=$TOKEN RATE=2000 HOLD=60s k6 run k6-http.js
BASE_URLS=$B TOKEN=$TOKEN CONNS=3000 PUB_RPS=10 k6 run k6-ws.js
# 20,000 sockets: two Bun clients, one of them publishing
BASE_URLS=$B TOKEN=$TOKEN CONNS=10000 HOLD=40 PUB_RPS=20 bun ws-client.ts &
BASE_URLS=$B TOKEN=$TOKEN CONNS=10000 HOLD=40 OFFSET=1 bun ws-client.ts
# replay: clients in three processes, the publisher in its own (Bun's fetch queues behind open streams)
for i in 0 1 2; do BASE_URLS=$B TOKEN=$TOKEN CLIENTS=500 PUB_RPS=0 HOLD=44 bun sse-replay.ts & done
BASE_URLS=$B TOKEN=$TOKEN CLIENTS=0 PUB_RPS=20 HOLD=40 bun sse-replay.ts
# the same for sockets; GAP_MS=7000 at 20 msgs/s misses more than the 100 kept: resync expected
for i in 0 1 2; do BASE_URLS=$B TOKEN=$TOKEN CLIENTS=500 PUB_RPS=0 HOLD=64 bun ws-replay.ts & done
BASE_URLS=$B TOKEN=$TOKEN CLIENTS=0 PUB_RPS=20 HOLD=60 bun ws-replay.ts
# frozen clients: each instance logs 'realtime client is not reading' and counts it on /metrics
BASE_URLS=$B TOKEN=$TOKEN CLIENTS=20 STALLED=30 PUB_RPS=20 PAD=16000 HOLD=40 bun ws-replay.ts
```

k6 1.4: the WebSocket module is `k6/experimental/websockets`; set `K6_AUTO_EXTENSION_RESOLUTION=false`
where k6 cannot reach its build service. One k6 process tops out near 3,000 sockets on 4 cores.

## Results, 2026-12-19 (temenos 1.7.0 + ADR-138; socket catch-up rows 1.8.0 + ADR-140)

One 4-core machine running everything: three app instances, Postgres 16, Redis, and the load
generators. Every number is limited by that sharing; on separate machines expect more.

| Round | Result |
|---|---|
| HTTP, 3 instances | 2,000 rps p95 19 ms; 3,000 rps p95 67 ms; 4,000 rps overloads the machine (CPU 93%, shared) |
| 10,000 sockets, 10 msgs/s | 100k frames/s, none lost, delivery p99 48 ms |
| 20,000 sockets, 20 msgs/s | 400k frames/s, none lost, delivery p99 97 ms, ~140 MB per instance |
| 9,000 sockets + 1,500 rps HTTP | HTTP p95 101 ms, 0 failed; delivery p99 100 ms, none lost |
| SSE replay, 1,500 clients | 11,500 reconnects to another instance, 199k messages replayed, 0 missing, 0 duplicate |
| Socket catch-up, 1,500 clients (ADR-140) | 16,500 reconnects to another instance, 299k messages replayed, 0 missing, 0 duplicate (before ADR-140: 13 duplicates) |
| Socket catch-up after 7 s at 20 msgs/s | 5,260 reconnects, 4,420 told `{ resync: true }` (140 missed, 100 kept), 0 missing between resyncs, 0 duplicate |
| 30 sockets that stop reading | all 30 closed at about 1 MB waiting and logged with path and user; `temenos_realtime_slow_clients_total` 10 on each instance |
| 500 sockets that stop reading | 1.7.0: one instance 89 MB to 8.3 GB. Now: 110 MB (each closed at 1 MB waiting) |
| One instance, 8,000 sockets, 25 msgs/s | 1.7.0: delivery p99 ~7 s. Now: ~0.1 s; JavaScript time 8 s to 3 s for the same work (the rest is the kernel's socket writes) |

## Framework cost per request (`bench.ts`), 2026-12-20 (ADR-141)

No database: what Temenos and Elysia cost around a handler. Run each scenario in its own process,
pinned, with logs into a pipe (`/dev/null` hides the cost of writing them):

```sh
for s in hello query post auth list notfound invalid health; do taskset -c 0 bun bench.ts $s | cat >/dev/null; done
PORT=3200 taskset -c 0 bun bench.ts | cat >/dev/null &   # then wrk -t2 -c64 -d8s http://127.0.0.1:3200/books/42
```

| Route (4-core VM, Bun 1.5, one core) | 1.9.0 | ADR-141 |
|---|---|---|
| `GET /books/:id` (`t.Numeric` param), wrk | 43.5k-44.0k rps | 52.8k-64.3k rps |
| `GET /books?author=&page=` (number in query), wrk | 26.9k-31.6k rps | 45.6k-48.3k rps |
| `POST /books` (integer in body), wrk | 25.6k rps | 40.9k-45.5k rps |
| `GET /health`, wrk | 63k-67k rps | 64k-69k rps |
| `GET /books/:id` over Postgres (`app.ts`), wrk | 9.4k-10.2k rps | 11.2k-12.5k rps |

## List routes over Postgres, 2026-12-20 (ADR-143)

`app.ts` pinned to one core, Postgres on two others, wrk on the fourth, interleaved with `main`:

```sh
PORT=3101 taskset -c 0 bun app.ts | cat >/dev/null &
taskset -c 3 wrk -t1 -c32 -d8s 'http://127.0.0.1:3101/books'
```

| Route (4-core VM, Bun 1.4, one core) | 1.9.1 | ADR-143 |
|---|---|---|
| `GET /books` (20 rows, two dates each) | 3.6k-4.7k rps | 5.6k-6.2k rps |
| `GET /books?filter[author]=&sort=-title` | 3.1k-3.7k rps | 6.0k-6.2k rps |
| `GET /books?search=` (Postgres scans the table) | ~340 rps | ~340 rps |

## Socket messages (`ws-bench.ts`), 2026-12-21 (ADR-147)

```sh
PORT=3200 taskset -c 0 bun bench.ts | cat >/dev/null &
P=$!; for c in 1 2 3; do SERVER_PID=$P N=200000 taskset -c $c bun ws-bench.ts & done; wait
```

Use three clients: one Bun client tops out near the server's speed, and a server that keeps waiting
for it spends more kernel time per message, which hides the difference.

| A socket route answering each message (4-core VM, Bun 1.4.4, one core) | 1.10.0 | ADR-147 |
|---|---|---|
| Server CPU per message | 3.7-4.1 µs | 2.2-2.9 µs |
| Messages answered per second | 274k-324k | 412k-559k |
