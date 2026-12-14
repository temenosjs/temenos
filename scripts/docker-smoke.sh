#!/usr/bin/env bash
# The Dockerfile `tmn new` writes, built for real: pack the packages, write an app (SQLite, so no
# database server is needed), build its image, run the migrations in it, wait for the image's own
# HEALTHCHECK to pass, then `docker stop` it and check the graceful shutdown exited with 0.
#
# The packages are not on npm when this runs, so the app installs them from tarballs in vendor/;
# that is the one change made to the generated Dockerfile (a COPY of vendor/ before each install).
#
# usage: bash scripts/docker-smoke.sh   (needs a running Docker daemon)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT=$(mktemp -d)
TAG="temenos-docker-smoke:$$"
NAME="temenos-docker-smoke-$$"
VOLUME="temenos-docker-smoke-$$"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
  docker image rm "$TAG" >/dev/null 2>&1 || true
  rm -rf "$OUT"
}
trap cleanup EXIT

echo "→ building and packing"
bun run build >/dev/null
(cd packages/temenos && bun pm pack --destination "$OUT" >/dev/null)
(cd plugins/drizzle && bun pm pack --destination "$OUT" >/dev/null)

echo "→ tmn new (sqlite, no auth, no queue)"
(cd "$OUT" && bun "$ROOT/packages/temenos/src/cli/bin.ts" new app --database sqlite --auth none --queue none --no-git --no-ai --json | grep -q '"ok":true')
APP="$OUT/app"
test -f "$APP/Dockerfile" && test -f "$APP/.dockerignore"
mkdir "$APP/vendor"
mv "$OUT"/temenos-[0-9]*.tgz "$APP/vendor/temenos.tgz"
mv "$OUT"/temenosjs-drizzle-*.tgz "$APP/vendor/temenos-drizzle.tgz"
bun -e '
  const file = process.argv[1]
  const pkg = await Bun.file(file).json()
  pkg.dependencies.temenos = "file:./vendor/temenos.tgz"
  pkg.dependencies["@temenosjs/drizzle"] = "file:./vendor/temenos-drizzle.tgz"
  await Bun.write(file, JSON.stringify(pkg, null, 2))
' "$APP/package.json"
sed -i 's|^COPY package.json bun.lock ./$|COPY package.json bun.lock ./\nCOPY vendor vendor|' "$APP/Dockerfile"
test "$(grep -c '^COPY vendor vendor$' "$APP/Dockerfile")" = 2
# behind a proxy that re-signs TLS, DOCKER_SMOKE_CA=<pem file> lets bun install inside the image trust it
if [ -n "${DOCKER_SMOKE_CA:-}" ]; then
  cp "$DOCKER_SMOKE_CA" "$APP/vendor/ca.pem"
  sed -i 's|^WORKDIR /app$|WORKDIR /app\nCOPY vendor/ca.pem /etc/smoke-ca.pem\nENV NODE_EXTRA_CA_CERTS=/etc/smoke-ca.pem|' "$APP/Dockerfile"
fi

echo "→ a table and its migration, the way a user makes them"
(cd "$APP" && bun install >/dev/null 2>&1)
(cd "$APP" && bun node_modules/.bin/tmn gen resource loans --json | grep -q '"ok":true')
(cd "$APP" && DATABASE_URL=file:./generate.db bun node_modules/.bin/tmn db generate --name init --json | grep -q '"ok":true')
rm -f "$APP"/generate.db*

echo "→ docker build"
docker build -q -t "$TAG" "$APP" >/dev/null

echo "→ tmn db migrate inside the image"
docker volume create "$VOLUME" >/dev/null
DB="DATABASE_URL=file:/app/data/app.db"
docker run --rm -e "$DB" -v "$VOLUME:/app/data" "$TAG" bun run tmn db migrate | grep -q 'Applied 1 migration'

echo "→ running it until its HEALTHCHECK passes"
# the same check the image defines, polled faster than its 30 s interval
docker run -d --name "$NAME" -e "$DB" -v "$VOLUME:/app/data" --health-interval 1s --health-start-period 1s "$TAG" >/dev/null
status=starting
for _ in $(seq 1 60); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$NAME")
  [ "$status" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || break
  sleep 1
done
if [ "$status" != healthy ]; then
  docker logs "$NAME" || true
  echo "  FAIL: the container did not become healthy (status: $status)"
  exit 1
fi
test "$(docker exec "$NAME" id -un)" = bun
docker exec "$NAME" bun -e 'const r = await fetch("http://localhost:3000/ready"); process.exit(r.ok ? 0 : 1)'

echo "→ docker stop: SIGTERM reaches the app"
docker stop --time 35 "$NAME" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$NAME")
if [ "$code" != 0 ]; then
  docker logs "$NAME" || true
  echo "  FAIL: the app exited with $code after SIGTERM, not 0"
  exit 1
fi
echo "  ok: the generated Dockerfile builds, migrates, passes its HEALTHCHECK as a non-root user, and shuts down cleanly"
