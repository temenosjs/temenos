#!/usr/bin/env bash
# usage: bench/socket.sh [rounds] [secs]  (server pinned to core 0, load generator on cores 2-7)
cd "$(dirname "$0")/.." || exit 1
R=${1:-5}; S=${2:-5}
for round in $(seq 1 "$R"); do
  for mode in plain temenos; do
    MODE=$mode PORT=3112 taskset -c 0 bun bench/server.ts >/dev/null & PID=$!
    sleep 1.5
    for kind in get post; do
      path=/hello/7; [ $kind = post ] && path=/v
      echo "$mode $kind $(taskset -c 2-7 bun bench/load.ts http://localhost:3112$path "$S" 64 $kind)"
    done
    kill $PID; wait $PID 2>/dev/null
  done
done
