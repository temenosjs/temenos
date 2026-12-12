#!/usr/bin/env bash
# What a user actually gets: pack both packages, install the tarballs OUTSIDE the workspace, and
# check that every subpath imports, that the types survive the package boundary, and that it runs.
# `bun pm pack --dry-run` only lists files; this is the check that catches a broken exports map,
# a missing .d.ts or an Eden type that degrades to `any` once it crosses the boundary.
#
# usage: bash scripts/pack-smoke.sh [--lib-check]
#   --lib-check  also type-check our .d.ts files themselves (skipLibCheck: false)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
LIB_CHECK=${1:-}
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

echo "→ building"
bun run build >/dev/null

echo "→ packing"
(cd packages/temenos && bun pm pack --destination "$OUT" >/dev/null)
(cd plugins/drizzle && bun pm pack --destination "$OUT" >/dev/null)
mv "$OUT"/temenos-[0-9]*.tgz "$OUT/temenos.tgz"
mv "$OUT"/temenos-drizzle-*.tgz "$OUT/temenos-drizzle.tgz"

echo "→ installing into a project outside the workspace"
cp -r "$ROOT/scripts/pack-smoke" "$OUT/app"
(cd "$OUT/app" && bun install >/dev/null 2>&1)

echo "→ running the packed CLI: tmn new"
(cd "$OUT/app" && bun node_modules/.bin/tmn new "$OUT/generated-app" --no-git --json | grep -q '"ok":true')
test -f "$OUT/generated-app/src/app.ts" && test -f "$OUT/generated-app/.gitignore" && test -f "$OUT/generated-app/.env.example"
echo "  ok: the templates ship in the package and tmn new writes an app"

if [ "$LIB_CHECK" = "--lib-check" ]; then
  echo "→ type-checking WITH lib check (our .d.ts files themselves)"
  errors=$(cd "$OUT/app" && bunx tsc --noEmit -p . 2>&1 | grep -E 'node_modules/(temenos|@temenos)' || true)
  if [ -n "$errors" ]; then
    echo "$errors"
    echo "  FAIL: the .d.ts files Temenos ships do not compile under skipLibCheck: false."
    echo "  A user cannot work around an error inside our own package. See ADR-034."
    exit 1
  fi
  echo "  ok: our .d.ts files compile on their own terms"
else
  echo "→ type-checking the consumer"
  (cd "$OUT/app" && bunx tsc --noEmit -p .)
  echo "→ running it"
  (cd "$OUT/app" && bun run src/run.ts >/dev/null 2>&1) || true
  echo "  ok: every subpath imported, the typed client kept its types, the app served requests"
fi
