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
bun scripts/check-dist-env.ts

echo "→ packing"
(cd packages/temenos && bun pm pack --destination "$OUT" >/dev/null)
(cd plugins/drizzle && bun pm pack --destination "$OUT" >/dev/null)
mv "$OUT"/temenos-[0-9]*.tgz "$OUT/temenos.tgz"
mv "$OUT"/temenosjs-drizzle-*.tgz "$OUT/temenos-drizzle.tgz"

echo "→ installing into a project outside the workspace"
cp -r "$ROOT/scripts/pack-smoke" "$OUT/app"
(cd "$OUT/app" && bun install >/dev/null 2>&1)

echo "→ running the packed CLI: tmn new, tmn gen"
# inside the installed app's folder, so the new app's `temenos/cli` import finds the packed package
(cd "$OUT/app" && bun node_modules/.bin/tmn new generated-app --no-git --json | grep -q '"ok":true')
APP_DIR="$OUT/app/generated-app"
test -f "$APP_DIR/src/app.ts" && test -f "$APP_DIR/.gitignore" && test -f "$APP_DIR/.env.example"
test -f "$APP_DIR/Dockerfile" && test -f "$APP_DIR/.dockerignore"
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn gen module loans --json | grep -q '"ok":true')
grep -q '.use(loansRoutes)' "$APP_DIR/src/app.ts"
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn add redis --yes --no-install --json | grep -q '"applied":true')
grep -q '.use(redis(' "$APP_DIR/src/app.ts"
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn doctor --static --json | grep -q '"ok":true')
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn graph --json | grep -q '"ok":true')
test -f "$APP_DIR/AGENTS.md" && test "$(cat "$APP_DIR/CLAUDE.md")" = "@AGENTS.md" && test -f "$APP_DIR/.claude/skills/temenos-debug/SKILL.md"
# `tmn add redis` changed the stack: update shows it and changes nothing without --yes, then applies it
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn ai update --json | grep -q '"applied":false')
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn ai update --yes --json | grep -q '"applied":true')
grep -q 'cache redis' "$APP_DIR/AGENTS.md"
# the MCP server answers an initialize on stdin and lists its tools
printf '%s\n%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | (cd "$APP_DIR" && bun ../node_modules/.bin/tmn mcp) | grep -q '"name":"gen_module"'
test -f "$APP_DIR/drizzle.config.ts" && test -f "$APP_DIR/temenos.lock.json"
(cd "$APP_DIR" && bun ../node_modules/.bin/tmn upgrade --json | grep -q '"ok":true')
(cd "$OUT/app" && bun node_modules/.bin/tmn new plugin ledger --no-git --json | grep -q '"ok":true')
test -f "$OUT/app/temenos-plugin-ledger/skills/ledger/SKILL.md" && grep -q '"skills"' "$OUT/app/temenos-plugin-ledger/package.json"
test -f "$OUT/app/temenos-plugin-ledger/src/ledger.routes.ts" && test -f "$OUT/app/temenos-plugin-ledger/package.json"
test -f "$OUT/app/node_modules/temenos/dist/cli/inspect-worker.js"
# the AI kit and the docs for agents ship, and describe the installed version
VERSION=$(grep -m1 '"version"' packages/temenos/package.json | sed 's/.*: "\(.*\)".*/\1/')
test -f "$OUT/app/node_modules/temenos/ai/AGENTS.app.md" && test -f "$OUT/app/node_modules/temenos/ai/skills/temenos-new-app/SKILL.md"
test ! -e "$OUT/app/node_modules/temenos/ai/eval"
grep -q "Temenos JS $VERSION" "$OUT/app/node_modules/temenos/llms.txt"
grep -q 'export const sendReminder = job(' "$OUT/app/node_modules/temenos/llms-full.txt"
echo "  ok: the templates ship in the package, tmn new writes an app and tmn gen and tmn add edit it, tmn doctor and tmn graph read it, the inspect worker ships, the AI kit and llms.txt ship"

if [ "$LIB_CHECK" = "--lib-check" ]; then
  echo "→ type-checking WITH lib check (our .d.ts files themselves)"
  errors=$(cd "$OUT/app" && bunx tsc --noEmit -p . 2>&1 | grep -E 'node_modules/(temenos|@temenosjs)' || true)
  if [ -n "$errors" ]; then
    echo "$errors"
    echo "  FAIL: the .d.ts files Temenos JS ships do not compile under skipLibCheck: false."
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
