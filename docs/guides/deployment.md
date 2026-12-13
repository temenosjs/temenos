# Deploy to production

What to do before and during a deploy: build, configure, migrate, run, and let the platform watch the app. Temenos does not choose a host for you. This page lists what the app needs from one.

## Build

```bash
bun run tmn build              # dist/<entry name>.js; packages stay in node_modules
bun run tmn build --binary     # one executable, dist/<app name>
```

- The bundle needs Bun and `bun install --production` on the server. Run it with `bun run tmn start`; it sets `NODE_ENV=production`. `start` does not rebuild, so build again after changing code.
- The binary needs neither Bun nor `node_modules` on the server. Add `--target bun-linux-x64` (or another Bun target) to build for a different platform. A binary does not read the project's `.env`: the host's environment variables are all it sees.

## Configure

The app reads its settings when it starts and stops with a message naming any variable that is missing or wrong, so a bad deploy fails at once instead of at the first request. Set every variable in `.env.example` on the host, and keep secrets in the host's secret store, not in the repository. [Environment variables](/guides/environment-variables) and the [reference](/reference/environment) list them.

What changes when `NODE_ENV` is `production`:

| Behavior | In production |
|---|---|
| API reference at `/docs` | Off unless you set `docs.enabled` |
| `Strict-Transport-Security` header | Sent (one year) |
| `/metrics` with no token | Logs a warning; set `METRICS_TOKEN` |
| CORS `'*'` with credentials | The app will not start |
| `/ready` error text | Left out (it can name hosts) |
| Mail with no mail plugin | An error, instead of printing the mail to the log |

## Migrate

Apply migrations before the new version takes traffic:

```bash
bun run tmn db migrate         # uses DATABASE_URL
```

Review generated migrations first. `tmn doctor` reports migrations not applied yet and statements that are risky on a live database. Use additive changes (new nullable column, new table) in one deploy and clean up in the next, so old and new versions can run side by side during a rolling deploy.

## More than one instance

By default, rate limits, idempotency keys and the cache live in the memory of each instance, so each instance has its own copy. Add a shared cache (`tmn add redis` or `memcached`) before running more than one, and a queue plugin so background jobs are not tied to one instance. `tmn doctor` flags the `shared-state` problem. Scheduled jobs run on one instance at a time through a database lock (or the queue's own scheduler); [Jobs](/guides/jobs) says which applies to your database and queue.

## Let the platform watch it

| Probe | Path | Meaning |
|---|---|---|
| Liveness | `/health` | `200` while the process runs; restart it if it fails |
| Readiness | `/ready` | `200` when every plugin is healthy, `503` when one is down or the app is stopping |

[Operations](/guides/operations) has the details, including `/metrics` for Prometheus.

On `SIGTERM` the app stops taking new connections, finishes running requests, stops plugins in reverse order and exits with `0`. After 30 seconds it cuts what is left and exits with `1`. Give your platform a grace period of at least 30 seconds, and let `/ready` turn `503` a few seconds before the process stops ([Graceful shutdown](/guides/graceful-shutdown)).

## Before the first deploy

```bash
bun run tmn doctor            # module rules, shared state, providers, then boots the app
bun run test
bun run tmn routes            # who can call what
```

## What is not here yet

`tmn new` does not write a Dockerfile or a platform config, and there is no deploy command. Use the host's own build step with the commands above.

## Related

- [Operations](/guides/operations)
- [Graceful shutdown](/guides/graceful-shutdown)
- [The `tmn` command line](/guides/cli)
