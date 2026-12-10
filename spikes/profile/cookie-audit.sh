#!/usr/bin/env bash
# Does a layer make Elysia build the cookie jar? That is the signature of the context-materialising
# bug fixed in ADR-030: a hook that hands the whole context to something else.
# usage: spikes/profile/cookie-audit.sh
set -u
cd "$(dirname "$0")/../.." || exit 1
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
LAYERS=${LAYERS:-"plain real:context real:timeout real:response real:validation real:auth real:errors real:logging real:ctx+logging"}
printf '%-22s %10s  %s\n' layer 'cookie %' verdict
for layer in $LAYERS; do
  rm -rf "$OUT/p"; mkdir -p "$OUT/p"
  taskset -c 0 bun --cpu-prof --cpu-prof-md --cpu-prof-dir="$OUT/p" --cpu-prof-interval=200 \
    spikes/profile/variant.ts "$layer" >/dev/null 2>&1
  md=$(ls "$OUT/p"/*.md 2>/dev/null | head -1)
  if [ -z "$md" ]; then printf '%-22s %10s  %s\n' "$layer" '-' 'no profile'; continue; fi
  # sum the self time of every cookie function, as a share of the profile
  pct=$(awk -F'|' '/cookies\.mjs|createCookieJar|parseCookie/ {gsub(/[ %]/,"",$2); s+=$2} END {printf "%.1f", s+0}' "$md")
  verdict=$(awk "BEGIN{print ($pct > 0.5) ? \"BUILDS COOKIE JAR\" : \"clean\"}")
  printf '%-22s %9s%%  %s\n' "$layer" "$pct" "$verdict"
done
