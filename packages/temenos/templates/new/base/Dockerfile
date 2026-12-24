# syntax=docker/dockerfile:1
# Build:  docker build -t {{name}} .
# Run:    docker run --env-file .env -p 3000:3000 {{name}}
# The build installs from bun.lock: run `bun install` once and commit the lockfile.
# What the build may read is limited by .dockerignore (no .env, keys, .npmrc or infra/).
# A private registry: never copy .npmrc into the image (it stays in a layer). Give it to the
# build as a secret, which no layer keeps:
#         docker build --secret id=npmrc,src=$HOME/.npmrc -t {{name}} .
# @if sql=yes
# Migrate before the new version takes traffic:
#         docker run --rm --env-file .env {{name}} bun run tmn db migrate
# @end

FROM oven/bun:1.5.0-slim AS base
WORKDIR /app

# every dependency, to bundle src/ into dist/
FROM base AS build
COPY package.json bun.lock ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc bun install --frozen-lockfile
COPY . .
RUN bun run tmn build

# only the dependencies the app needs to run
FROM base AS deps
COPY package.json bun.lock ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc bun install --frozen-lockfile --production

FROM base
ENV NODE_ENV=production
COPY --from=deps /app/node_modules node_modules
COPY --from=build /app/dist dist
# the sources stay next to the bundle, for `bun run tmn ...` inside the image
COPY . .
# @if database=sqlite
# the database file lives here: mount a volume and set DATABASE_URL=file:/app/data/{{dbname}}.db
RUN mkdir -p data && chown bun:bun data
VOLUME /app/data
# @end
USER bun
EXPOSE 3000
# /health answers 200 while the process runs; the platform's own probes can use /health and /ready
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://localhost:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# bun runs as PID 1 and gets SIGTERM itself, so the app's graceful shutdown runs on `docker stop`
# (give it more than the 10 s default: docker stop --time 35)
CMD ["bun", "dist/main.js"]
