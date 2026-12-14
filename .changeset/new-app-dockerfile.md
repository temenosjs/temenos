---
'temenos': minor
---

`tmn new` writes a `Dockerfile` and a `.dockerignore`: a multi-stage build on `oven/bun:1.4-slim` that bundles the app with `tmn build`, installs only production dependencies, runs as the `bun` user with `NODE_ENV=production`, checks `/health` in a `HEALTHCHECK`, and lets `docker stop` reach the app's graceful shutdown. With SQLite it keeps the database file on a volume. `tmn db migrate` runs inside the image.
