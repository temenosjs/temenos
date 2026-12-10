#!/usr/bin/env bash
# Each variant in its own process, repeated, best taken. usage: spikes/profile/run.sh [repeats]
set -u
cd "$(dirname "$0")/../.." || exit 1
R=${1:-3}
VARIANTS=${VARIANTS:-"plain ctl:onRequest ctl:onAfterResponse ctl:both log:now log:weakmap log:closure log:eager log:guarded real:logging val:key val:twolevel real:validation ctx:enterWith ctx:enterWith+header real:context real:ctx+logging"}
declare -A best
for _ in $(seq 1 "$R"); do
  for v in $VARIANTS; do
    us=$(taskset -c 0 bun spikes/profile/variant.ts "$v" 2>/dev/null | tail -1)
    [ -z "$us" ] && continue
    cur=${best[$v]:-999}
    if awk "BEGIN{exit !($us < $cur)}"; then best[$v]=$us; fi
  done
done
p=${best[plain]}
printf '%-26s %10s %10s\n' variant µs/req 'over plain'
for v in $VARIANTS; do
  printf '%-26s %10s %10s\n' "$v" "${best[$v]}" "$(awk "BEGIN{printf \"%+.3f\", ${best[$v]} - $p}")"
done
