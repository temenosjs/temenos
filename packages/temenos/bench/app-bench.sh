#!/usr/bin/env bash
# Database-backed comparison: the same books app as plain Elysia and as a Temenos app.
# usage: bench/app-bench.sh [seconds] [rounds] [connections]   (needs `docker compose up -d postgres`)
set -u
cd "$(dirname "$0")/.." || exit 1
SECS=${1:-5}; ROUNDS=${2:-3}; CONNS=${3:-32}; PORT=${PORT:-3114}
for kind in ${KINDS:-get list post}; do
  echo "== $kind =="
  for mode in ${MODES:-plain temenos}; do
    if curl -fsS "http://localhost:$PORT/books/1" >/dev/null 2>&1; then echo "port $PORT is already in use: stop that server first" >&2; exit 1; fi
    MODE=$mode PORT=$PORT taskset -c 0 bun bench/app-server.ts >/dev/null 2>&1 &
    pid=$!
    for _ in $(seq 1 60); do curl -fsS "http://localhost:$PORT/books/1" >/dev/null 2>&1 && break; sleep 0.25; done
    PORT=$PORT taskset -c 2-7 bun bench/app-load.ts "$kind" 2 "$CONNS" >/dev/null   # warm up
    for r in $(seq 1 "$ROUNDS"); do
      printf '%-8s ' "$mode"; PORT=$PORT taskset -c 2-7 bun bench/app-load.ts "$kind" "$SECS" "$CONNS"
    done
    kill $pid 2>/dev/null; wait $pid 2>/dev/null
  done
done
