#!/usr/bin/env bash
# The packages the way a user gets them, run the way a user runs them. The rest of the test suite
# calls app.handle() on the sources; this script packs every package to a tarball, writes a new app
# with the packed `tmn new`, installs it from those tarballs outside the workspace, and talks to it
# over a real port (scripts/e2e/checks.ts):
#
#   bundle (NODE_ENV=production)   `bun run start`   `bun run dev`   bundle (NODE_ENV=development)
#   the compiled binary, alone in an empty folder    the Docker image `tmn new` writes
#   two instances behind a round-robin proxy, sharing Postgres and Redis
#
# Each one checks /health and /ready, routes with params, login and roles, validation errors,
# Idempotency-Key, a resource() on Postgres, rate limits, what NODE_ENV changes, and a SIGTERM with a
# request in flight (answered, exit code 0). Two instances add: one rate-limit budget, one
# Idempotency-Key (also when both race on it), one cache, and a cron that runs once per occurrence.
#
# usage: bash scripts/e2e.sh
#   needs Postgres and Redis (docker compose up -d postgres redis) and, unless E2E_DOCKER=0, Docker.
#   E2E_POSTGRES_URL  an admin connection; a database is created and dropped for the run
#                     (default postgres://temenos:temenos@localhost:15429/temenos_test, docker-compose.yml)
#   E2E_REDIS_URL     a Redis this run may flush (default redis://localhost:6379/5)
#   E2E_DOCKER=0      skip the Docker image (local runs without a daemon; CI always runs it)
#   DOCKER_SMOKE_CA   a PEM file for `bun install` inside the image, behind a proxy that re-signs TLS
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT=$(mktemp -d)
ADMIN_URL=${E2E_POSTGRES_URL:-postgres://temenos:temenos@localhost:15429/temenos_test}
DB_NAME="temenos_e2e_$$"
TAG="temenos-e2e:$$"
CHECKS="$ROOT/scripts/e2e/checks.ts"

sql() { bun -e 'const db = new Bun.SQL(process.argv[1]); await db.unsafe(process.argv[2]); await db.close()' "$ADMIN_URL" "$1"; }
cleanup() {
  [ "${E2E_DOCKER:-1}" = 0 ] || docker image rm "$TAG" >/dev/null 2>&1 || true
  sql "drop database if exists $DB_NAME with (force)" >/dev/null 2>&1 || true
  rm -rf "$OUT"
}
trap cleanup EXIT

export DATABASE_URL="${ADMIN_URL%/*}/$DB_NAME"
export REDIS_URL=${E2E_REDIS_URL:-redis://localhost:6379/5}
export JWT_SECRET="e2e-$(bun -e 'console.log(crypto.randomUUID())')-at-least-32-characters"
unset NODE_ENV

echo "→ building and packing every package"
bun run build >/dev/null
bun scripts/check-dist-env.ts
mkdir "$OUT/tarballs"
for dir in packages/temenos plugins/*; do
  (cd "$dir" && bun pm pack --destination "$OUT/tarballs" >/dev/null)
done

echo "→ tmn new, from the packed CLI"
mkdir "$OUT/cli"
TEMENOS_TGZ=$(ls "$OUT"/tarballs/temenos-[0-9]*.tgz 2>/dev/null || true)
[ -n "$TEMENOS_TGZ" ] || { echo "no temenos tarball in: $(ls "$OUT/tarballs")"; exit 1; }
printf '{ "private": true, "dependencies": { "temenos": "file:%s" } }\n' "$TEMENOS_TGZ" >"$OUT/cli/package.json"
(cd "$OUT/cli" && bun install >"$OUT/cli-install.log" 2>&1) || { cat "$OUT/cli-install.log"; exit 1; }
(cd "$OUT" && bun cli/node_modules/.bin/tmn new app --database postgres --auth jwt --queue none --cache redis --mail none --no-git --json >"$OUT/new.json" 2>&1) || true
grep -q '"ok":true' "$OUT/new.json" || { cat "$OUT/new.json"; exit 1; }
APP="$OUT/app"

echo "→ installing the app from the tarballs"
# the packages are not on npm yet: every temenos package resolves to its tarball, also as a dependency
# of another one (overrides), from vendor/ so the Docker build can copy them in
mv "$OUT/tarballs" "$APP/vendor"
bun -e '
  const [file, ...tarballs] = process.argv.slice(1)
  const pkg = await Bun.file(file).json()
  const local = {}
  for (const path of tarballs) {
    const tgz = path.split("/").pop()
    const name = tgz.startsWith("temenosjs-") ? `@temenosjs/${tgz.slice(10).replace(/-\d.*$/, "")}` : "temenos"
    local[name] = `file:./vendor/${tgz}`
  }
  for (const name of Object.keys(pkg.dependencies)) if (local[name]) pkg.dependencies[name] = local[name]
  pkg.overrides = local
  await Bun.write(file, JSON.stringify(pkg, null, 2))
' "$APP/package.json" "$APP"/vendor/*.tgz
(cd "$APP" && bun install >/dev/null 2>&1)
tmn() { (cd "$APP" && bun node_modules/.bin/tmn "$@"); }

echo "→ tmn gen, with the app's own tmn"
# after the install: tmn loads temenos.config.ts, which imports temenos from the app's node_modules
tmn gen module fines --json | grep -q '"ok":true'
tmn gen resource members --json | grep -q '"ok":true'
# the module's code and a version() column on the resource: scripts/e2e/fixture
cp -r "$ROOT/scripts/e2e/fixture/." "$APP/"
mv "$APP/src/modules/fines/fines.test-fixture.ts" "$APP/src/modules/fines/fines.test.ts"

echo "→ the app type-checks and its own tests pass"
(cd "$APP" && bunx tsc --noEmit)
(cd "$APP" && bun test 2>&1 | tail -1)

echo "→ a fresh database, migrated with tmn db"
sql "create database $DB_NAME" >/dev/null
tmn db generate --name init --json | grep -q '"ok":true'
tmn db migrate | grep -q 'Applied 1 migration'
tmn doctor --json | grep -q '"ok":true' || { tmn doctor; exit 1; }

echo "→ tmn build"
tmn build >/dev/null
checks() { (cd "$APP" && bun "$CHECKS" "$@"); }
checks single bundle-production production -- env NODE_ENV=production bun dist/main.js
checks single bundle-development development -- env NODE_ENV=development bun dist/main.js
checks single 'bun run start' production -- bun run start
checks single 'bun run dev' development -- bun run dev
checks multi 'two instances' -- env NODE_ENV=production bun dist/main.js

echo "→ tmn build --binary, run alone in an empty folder"
tmn build --binary >/dev/null
mkdir "$OUT/server"
mv "$APP/dist/app" "$OUT/server/app"
(cd "$OUT/server" && bun "$CHECKS" single binary production -- ./app)

if [ "${E2E_DOCKER:-1}" = 0 ]; then
  echo "  skipped: the Docker image (E2E_DOCKER=0)"
else
  echo "→ the Dockerfile tmn new wrote"
  sed -i 's|^COPY package.json bun.lock ./$|COPY package.json bun.lock ./\nCOPY vendor vendor|' "$APP/Dockerfile"
  test "$(grep -c '^COPY vendor vendor$' "$APP/Dockerfile")" = 2
  if [ -n "${DOCKER_SMOKE_CA:-}" ]; then
    cp "$DOCKER_SMOKE_CA" "$APP/vendor/ca.crt"
    sed -i 's|^WORKDIR /app$|WORKDIR /app\nCOPY vendor/ca.crt /etc/smoke-ca.crt\nENV NODE_EXTRA_CA_CERTS=/etc/smoke-ca.crt|' "$APP/Dockerfile"
  fi
  for attempt in 1 2 3; do
    docker build -q -t "$TAG" "$APP" >/dev/null && break
    [ "$attempt" = 3 ] && exit 1
    echo "  docker build failed (attempt $attempt), retrying in 30 s"
    sleep 30
  done
  # the host's network, so the container reaches Postgres and Redis on localhost
  checks single docker production -- docker run --rm --network host \
    -e PORT -e E2E_INSTANCE -e DATABASE_URL -e REDIS_URL -e JWT_SECRET "$TAG"
fi
echo "  ok: the packed packages work as a user runs them"
