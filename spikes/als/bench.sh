#!/usr/bin/env bash
# usage: bench.sh <rounds> <secs>; alternates modes to cancel drift. Server pinned to core 0, load on 2-7.
R=${1:-5}; S=${2:-6}
for round in $(seq 1 $R); do
  for mode in plain als als-counter; do
    MODE=$mode PORT=3111 taskset -c 0 bun server.ts >/dev/null & PID=$!
    sleep 1.5
    for kind in get post; do
      path=/hello; [ $kind = post ] && path=/v
      rps=$(taskset -c 2-7 bun load.ts http://localhost:3111$path $S 64 $kind)
      echo "$mode $kind $rps"
    done
    kill $PID; wait $PID 2>/dev/null
  done
done
