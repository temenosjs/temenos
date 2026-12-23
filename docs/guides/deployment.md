# Deploy to production

What to do before and during a deploy: build, configure, migrate, run, and let the platform watch the app. Temenos JS does not choose a host for you. This page lists what the app needs from one.

## Build

```bash
bun run tmn build              # dist/<entry name>.js; packages stay in node_modules
bun run tmn build --binary     # one executable, dist/<app name>
```

- The bundle needs Bun and `bun install --production` on the server. Run it with `bun run tmn start`; it sets `NODE_ENV=production`. `start` does not rebuild, so build again after changing code.
- The binary needs neither Bun nor `node_modules` on the server. Add `--target bun-linux-x64` (or another Bun target) to build for a different platform. It runs with `NODE_ENV=production` unless the host sets `NODE_ENV`. It reads the host's environment variables and a `.env` file in the folder it is started from, if there is one; the project's `.env` is not built into it.

## Configure

The app reads its settings when it starts and stops with a message naming any variable that is missing or wrong, so a bad deploy fails at once instead of at the first request. Set every variable in `.env.example` on the host, and keep secrets in the host's secret store, not in the repository. [Environment variables](/guides/environment-variables) and the [reference](/reference/environment) list them.

What changes when `NODE_ENV` is `production`:

| Behavior | In production |
|---|---|
| API reference at `/docs` | Off unless you set `docs.enabled` |
| `Strict-Transport-Security` header | Sent (one year) |
| `/metrics` with no token | Logs a warning; set `METRICS_TOKEN` |
| `X-Forwarded-For` arrives while `trustProxy` is off | Logs a warning once; set `TRUST_PROXY` |
| CORS `'*'` with credentials | The app will not start |
| `/ready` error text | Left out (it can name hosts) |
| Mail with no mail plugin | An error, instead of printing the mail to the log |

## Migrate

Apply migrations before the new version takes traffic:

```bash
bun run tmn db migrate         # uses MIGRATION_DATABASE_URL, else DATABASE_URL
```

Review generated migrations first. `tmn doctor` reports migrations not applied yet and statements that are risky on a live database. Use additive changes (new nullable column, new table) in one deploy and clean up in the next, so old and new versions can run side by side during a rolling deploy.

## More than one instance

By default, rate limits, idempotency keys and the cache live in the memory of each instance, so each instance has its own copy. Add a shared cache (`tmn add redis` or `memcached`) before running more than one, and a queue plugin so background jobs are not tied to one instance. `tmn doctor` flags the `shared-state` problem. Behind a load balancer or ingress, set `TRUST_PROXY=1` (the number of proxies in front) so rate limits count each client, not the proxy; `tmn doctor` flags it (`trust-proxy`). Scheduled jobs run on one instance at a time through a database lock (or the queue's own scheduler); [Jobs](/guides/jobs) says which applies to your database and queue.

## Let the platform watch it

| Probe | Path | Meaning |
|---|---|---|
| Liveness | `/health` | `200` while the process runs; restart it if it fails |
| Readiness | `/ready` | `200` when every plugin is healthy, `503` when one is down or the app is stopping |

[Operations](/guides/operations) has the details, including `/metrics` for Prometheus.

On `SIGTERM` the app stops taking new connections, finishes running requests, stops plugins in reverse order and exits with `0`. After 30 seconds it cuts what is left and exits with `1`. Give your platform a grace period of at least 30 seconds, and let `/ready` turn `503` a few seconds before the process stops ([Graceful shutdown](/guides/graceful-shutdown)).

## Before the first deploy

Go through the [production checklist](/guides/production-checklist), and run:

```bash
bun run tmn doctor            # module rules, shared state, providers, then boots the app
bun run test
bun run tmn routes            # who can call what
```

## Docker

`tmn new` writes a `Dockerfile` and a `.dockerignore`. The image bundles the app with `tmn build`, installs only the production dependencies, sets `NODE_ENV=production` and runs as the unprivileged `bun` user on `oven/bun:1.5.0-slim`.

```bash
bun install                                       # writes bun.lock: the image installs from it, so commit it
docker build -t library-api .
docker run --rm --env-file .env library-api bun run tmn db migrate
docker run -d --env-file .env -p 3000:3000 library-api
docker stop --time 35 <container>                 # SIGTERM; longer than the 30 s shutdown
```

- **What the image holds.** `.dockerignore` keeps out of the build, at any depth: `.env` files, `.npmrc`, keys and certificates (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`), cloud sign-ins (`.aws`, `*credentials*.json`, `service-account*.json`), Terraform state, database files (`*.db`, `*.sqlite*`, `dump.rdb`), `.git` and the whole `infra/` folder. A file the app reads at run time that one of these lines leaves out, such as a public CA certificate, needs a `!path/to/file` line at the end of `.dockerignore`.
- **A private registry.** Do not copy `.npmrc` into the image: a token in it stays in a layer. The `Dockerfile` reads it as a build secret, which no layer keeps: `docker build --secret id=npmrc,src=$HOME/.npmrc -t library-api .`
- **Environment.** Nothing from `.env` is copied into the image (`.dockerignore` keeps it out). Pass variables at run time with `--env-file` or `-e`, or from the platform's secret store. Inside a container `localhost` is the container itself, so point `DATABASE_URL` and `REDIS_URL` at the database's real host.
- **Health.** The image's `HEALTHCHECK` calls `/health` every 30 seconds. Platforms that ignore it (Kubernetes, most hosted runners) should probe `/health` and `/ready` themselves, as in the table above; the [Kubernetes files](/guides/kubernetes) do.
- **Shutdown.** `bun` is the container's first process, so `docker stop` sends `SIGTERM` straight to the app. Docker's own wait is 10 seconds; pass `--time 35` (Compose: `stop_grace_period: 35s`) so the 30 second graceful shutdown can finish.
- **Migrations.** The sources stay in the image next to the bundle, so `bun run tmn db migrate` works in a one-off container before the new version starts.
- **SQLite.** The image has a `/app/data` volume the app can write: set `DATABASE_URL=file:/app/data/<name>.db` and mount a volume there, or every new container starts with an empty database. One instance only.
- **Another port.** Set `PORT`; the health check reads it. Change `EXPOSE` too if your platform uses it.

The file is yours to change: another base image, `tmn build --binary` on a `distroless` image, or extra system packages.

## Kubernetes

`tmn gen infra --target k8s` writes the manifests (probes, autoscaler, disruption budget, migration Job, Ingress, NetworkPolicies for incoming and outgoing traffic) and a `deploy.sh` that migrates before it rolls out; `--target helm` writes the same as a Helm chart. See [Deploy to Kubernetes](/guides/kubernetes).

## Other platforms

There is no config for hosted platforms (Fly, Render and the like). Use the host's own build step with the image or the commands above.

## Related

- [Deploy to Kubernetes](/guides/kubernetes)
- [Operations](/guides/operations)
- [Graceful shutdown](/guides/graceful-shutdown)
- [The `tmn` command line](/guides/cli)
