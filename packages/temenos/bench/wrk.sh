#!/usr/bin/env bash
# Socket benchmark with wrk, one Temenos layer at a time.
# usage: bench/wrk.sh <path-to-wrk> [seconds] [rounds]
# The server is pinned to core 0 and wrk to cores 2-7, as bench/socket.sh does.
set -u
cd "$(dirname "$0")/.." || exit 1
WRK=${1:?usage: bench/wrk.sh <path-to-wrk> [seconds] [rounds]}
SECS=${2:-5}
ROUNDS=${3:-3}
PORT=${PORT:-3113}
LAYERS=${LAYERS:-"plain ctx ctx+tmo ctx+tmo+rsp +val +usr +err +log full"}
KINDS=${KINDS:-"get post"}

POST_LUA=$(mktemp /tmp/wrk-post-XXXXXX.lua)
printf 'wrk.method = "POST"\nwrk.body = \x27{"name":"x"}\x27\nwrk.headers["Content-Type"] = "application/json"\n' >"$POST_LUA"
trap 'rm -f "$POST_LUA"' EXIT

run_one() {  # layer, kind -> "rps p50"
  local layer=$1 kind=$2 path=/hello/7 args=()
  [ "$kind" = post ] && path=/v && args=(-s "$POST_LUA")
  LAYER=$layer PORT=$PORT taskset -c "${SERVER_CPUS:-0}" bun bench/layer-server.ts >/dev/null 2>&1 &
  local pid=$!
  for _ in $(seq 1 40); do
    curl -fsS "http://localhost:$PORT/hello/1" >/dev/null 2>&1 && break
    sleep 0.25
  done
  local out
  out=$(taskset -c "${WRK_CPUS:-2-7}" "$WRK" -t"${WRK_THREADS:-4}" -c64 -d"${SECS}s" --latency "${args[@]}" "http://localhost:$PORT$path" 2>/dev/null)
  kill $pid 2>/dev/null; wait $pid 2>/dev/null
  # a layer that answers non-2xx is a broken measurement, not a fast one
  if grep -q 'Non-2xx or 3xx' <<<"$out"; then echo "0 broken"; return; fi
  awk '/^Requests\/sec:/ {rps=$2} /^  *50%/ {p50=$2} END {printf "%s %s", rps, p50}' <<<"$out"
}

for kind in $KINDS; do
  echo "== $kind =="
  for layer in $LAYERS; do
    best=0; lat=""
    for _ in $(seq 1 "$ROUNDS"); do
      read -r rps p50 <<<"$(run_one "$layer" "$kind")"
      [ -z "${rps:-}" ] && continue
      if awk "BEGIN{exit !($rps > $best)}"; then best=$rps; lat=$p50; fi
    done
    printf '%-14s %12s rps   p50 %s\n' "$layer" "$best" "$lat"
  done
done
