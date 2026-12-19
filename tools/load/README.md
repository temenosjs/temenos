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
```

k6 1.4: the WebSocket module is `k6/experimental/websockets`; set `K6_AUTO_EXTENSION_RESOLUTION=false`
where k6 cannot reach its build service. One k6 process tops out near 3,000 sockets on 4 cores.

## Results, 2026-12-19 (temenos 1.7.0 + ADR-138)

One 4-core machine running everything: three app instances, Postgres 16, Redis, and the load
generators. Every number is limited by that sharing; on separate machines expect more.

| Round | Result |
|---|---|
| HTTP, 3 instances | 2,000 rps p95 19 ms; 3,000 rps p95 67 ms; 4,000 rps overloads the machine (CPU 93%, shared) |
| 10,000 sockets, 10 msgs/s | 100k frames/s, none lost, delivery p99 48 ms |
| 20,000 sockets, 20 msgs/s | 400k frames/s, none lost, delivery p99 97 ms, ~140 MB per instance |
| 9,000 sockets + 1,500 rps HTTP | HTTP p95 101 ms, 0 failed; delivery p99 100 ms, none lost |
| SSE replay, 1,500 clients | 11,500 reconnects to another instance, 199k messages replayed, 0 missing, 0 duplicate |
| 500 sockets that stop reading | 1.7.0: one instance 89 MB to 8.3 GB. Now: 110 MB (each closed at 1 MB waiting) |
| One instance, 8,000 sockets, 25 msgs/s | 1.7.0: delivery p99 ~7 s. Now: ~0.1 s; JavaScript time 8 s to 3 s for the same work (the rest is the kernel's socket writes) |
