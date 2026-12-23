# Production checklist

What usually goes wrong when an app meets real users, what Temenos JS already does about it, and what
is left for you. Go through it before the first launch, and again when traffic grows tenfold.

Start with the two commands that check most of it for you:

```bash
bun run tmn doctor     # shared state, migrations, providers, proxy settings; then boots the app
bun run tmn routes     # who can call what
```

## What to do yourself

### Performance

- [ ] Lists are paged: use [`listQuery()`](/guides/lists) or [`resource()`](/guides/resource), which cap the page size.
- [ ] Foreign keys and the columns you filter and sort by have an [index](/guides/database#indexes).
- [ ] The log of a staging run shows no [`slow query` and no N+1](/guides/logging#slow-queries-and-n-1).
- [ ] Heavy computing (exports, PDFs, images) runs in a [job](/guides/jobs) in its own process, and the log never says [the event loop was blocked](/guides/logging#a-blocked-event-loop).
- [ ] Pages many people read come from [`cache.wrap`](/guides/cache).
- [ ] Calls to other services that do not depend on each other run together: `Promise.all([...])`.
- [ ] You ran a [load test](/guides/load-testing) against staging and know what one instance takes.

### Security

- [ ] `tmn routes` shows only the routes you mean to be `public`.
- [ ] Every handler that loads one record by id checks whose it is ([ownership](/guides/authorization)).
- [ ] Login, sign-up and password reset have a tighter [rate limit](/guides/rate-limiting).
- [ ] `CORS_ORIGINS` lists your own sites, and `TRUST_PROXY` the number of proxies in front.
- [ ] Secrets come from the platform's secret store (or [files](/guides/environment-variables)), not from the repository.
- [ ] Personal fields are marked `pii: true`, so [logs](/guides/logging#what-is-hidden) hide them.
- [ ] `/metrics` has a token, and `/heap` is off.
- [ ] Something updates your dependencies every week (Dependabot, Renovate) and CI runs `bun audit`.

### Database

- [ ] `instances × max` of the [pool](/guides/database#pool-size-and-timeouts) stays below the database's `max_connections`.
- [ ] A `statement_timeout` is set (new apps have one).
- [ ] Writes that belong together are in one `transaction()`; payments and other calls that must not happen twice take an [idempotency key](/guides/idempotency).
- [ ] Backups run every day, and you have [restored one](#back-up-and-restore).

### Deployment

- [ ] The platform probes `/health` and `/ready`, and waits 30 seconds or more on `SIGTERM`.
- [ ] Two instances or more, with a [shared cache and a queue](/guides/deployment#more-than-one-instance).
- [ ] Migrations run once, before the new version, and only [add](#roll-back-a-deploy) things.
- [ ] You have [rolled back](#roll-back-a-deploy) once on staging.

### Monitoring

- [ ] Logs are collected and can be searched by `requestId`.
- [ ] Errors reach an error tracker (`tmn add sentry`).
- [ ] The [dashboard and alerts](/guides/operations#dashboards-and-alerts) are installed, and an alert has reached a person once.

## What Temenos JS does for you

| Problem | Already there | More |
|---|---|---|
| One failing request stops the server | Every error is caught, logged and answered in one format, without a stack trace | [Errors](/guides/errors) |
| A slow handler holds a request forever | Requests end after a time limit; bodies have a size limit | [Limits](/guides/limits) |
| Another service is slow or down | `http` has timeouts and retries that wait longer each time; `circuitBreaker` stops calling it | [HTTP client](/guides/http) |
| All database connections are busy | A pool limit, timeouts, `503` with `Retry-After` instead of a pile-up, and metrics for the pool | [Database](/guides/database#pool-size-and-timeouts) |
| A slow or repeated query | Named in the log, counted on `/metrics` | [Logging](/guides/logging#slow-queries-and-n-1) |
| A request blocks all others | Named in the log, counted on `/metrics` | [Logging](/guides/logging#a-blocked-event-loop) |
| A popular cached value expires | One caller per instance computes it, the others wait for it | [Cache](/guides/cache#when-a-busy-key-expires) |
| Memory grows for days | Memory on `/metrics` with an alert; `/heap` says what grows | [Operations](/guides/operations#find-a-memory-leak) |
| Two people edit the same record | A `version()` column makes `resource()` answer `409` to the later one | [Resource](/guides/resource) |
| Payment taken, stock not updated | `transaction()`, events that survive a crash, sagas across services | [Events](/guides/events), [Microservices](/guides/microservices) |
| A request is sent twice | Idempotency keys | [Idempotency](/guides/idempotency) |
| Injection, forged and oversized input | Every input is checked against its schema; database plugins send values apart from the SQL | [Validation](/guides/validation) |
| Cross-site requests, clickjacking | CSRF check, CORS closed by default, security headers | [Security](/guides/security) |
| Brute force and floods | A rate limit on every route | [Rate limiting](/guides/rate-limiting) |
| A missing or wrong setting | The app does not start and names the variable | [Environment variables](/guides/environment-variables) |
| Requests cut off by a deploy | It stops taking requests, finishes the open ones, then exits | [Graceful shutdown](/guides/graceful-shutdown) |
| "It fails sometimes, only in production" | One line per request, with an id that is also in the error the user sees | [Logging](/guides/logging) |

A rate limit slows a flood down; a large attack has to be stopped before it reaches the app, by your
CDN or load balancer.

## Back up and restore

Temenos JS does not back up your database. A managed one (Neon, Supabase, RDS, Cloud SQL, Atlas) does,
once it is turned on: check that it is, how many days it keeps, and that it can go back to a moment
(point-in-time recovery), so a wrong `delete` costs minutes of data and not a day.

If you run Postgres yourself, make a dump every night and store it somewhere else:

```bash
pg_dump --format=custom --file=library-$(date +%F).dump "$DATABASE_URL"
```

A backup nobody has restored is a hope. Try it now, into an empty database, and again every few months:

```bash
createdb library_restore
pg_restore --no-owner --dbname=library_restore library-2026-12-23.dump
```

Then start the app against it, look at a few records, and note how long all of it took: that is how
long you are down on the bad day. `pg_dump` must be the server's version or newer. Uploaded files
are not in the database: turn on versioning for the bucket.

## Roll back a deploy

Keep the previous image, and go back to it first; look for the cause afterwards.

```bash
kubectl rollout undo deployment/loans      # Kubernetes
```

Elsewhere, deploy the previous tag again. This only works when the previous version can still use the
database, and migrations are not undone. So change the database in two deploys:

1. **Add.** A new nullable column or table; the code writes the old and the new one. The previous
   version keeps working next to it.
2. **Remove**, in a later deploy, once nothing reads the old one.

To rename a column, add the new one, copy the values, and drop the old one in the next release. A
[feature flag](/guides/flags) turns a change off without a deploy.

## Related

- [Deploy to production](/guides/deployment)
- [Health, readiness and metrics](/guides/operations)
- [Load and chaos testing](/guides/load-testing)
