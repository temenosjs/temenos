# Upgrade Temenos JS

How to move an app to a new Temenos JS release, with the least surprise. Temenos JS uses semantic versioning, and a release that asks something of your code ships a codemod that does it for you.

## The usual upgrade

```bash
bun outdated                                  # what is newer
bun update temenos @temenosjs/drizzle ...       # the packages you use, together
bun add -g temenos@latest                     # the tmn command on your computer, when you installed it
bunx temenos upgrade                          # what the release needs; changes nothing
bunx temenos upgrade --codemods               # shows the diff of the pending codemods, then applies on yes
bunx temenos doctor
bun test
```

`bunx temenos` runs the app's own copy, so the checks match the version the app uses.

Update `temenos` and every `@temenosjs/*` package in one command: `tmn doctor` (`plugin-versions`) reports a plugin made for a different `temenos` release (its `temenos` peer range does not include the installed one). Plugins have their own version numbers, so `@temenosjs/drizzle` 0.1.1 next to `temenos` 0.2.0 is normal.

## What `tmn upgrade` shows

- the installed and wanted version of `temenos` and each `@temenosjs/*` package;
- the codemods that are still pending;
- the steps to take.

It makes no network request and changes nothing. Add `--codemods` to run them.

## Codemods

A codemod is a change a release asks of your code, such as a renamed function or a moved import, written once by the release so you do not do it by hand.

- They show the diff first and apply with `--yes` or when you answer yes. A codemod that fails changes no file.
- The ids of the ones already applied are in `temenos.lock.json`. **Commit that file.**
- `tmn new` writes it with every codemod of the release, because a new app is already up to date. An older project without it counts every codemod as pending, and codemods do nothing on code that is already up to date.

### Worth a look: new APIs and changed behaviour

Some codemods change nothing. They point at places in your code, with file and line, where a newer release has an API that does the same work, or where a release changed what the code does. `tmn upgrade` lists them under "Worth a look" while they are pending (`hints` with `--json`):

```text
Worth a look (new APIs and changed behaviour; nothing is changed for these):
  src/common/audit.ts:14 reads a client-address or request-id header by hand: currentRequest() from 'temenos' gives { id, ip }, and the ip follows security.trustProxy (1.7.0)
  src/loans/loans.routes.ts:31 chooses status 200: since 1.9 a POST answers 200 here instead of 201 (...) (1.9.0)
```

| Codemod | Since | Points at |
|---|---|---|
| `current-request` | 1.7.0 | Client address or request id read from headers (`x-forwarded-for`, `x-request-id`, ...) or `server.requestIP()`: use `currentRequest()` |
| `env-boolean-number` | 1.7.0 | `process.env.X === 'true'`, `Number(process.env.X)`: declare `t.Boolean()` / `t.Number()` in `defineEnv` |
| `job-on-failure` | 1.8.0 | A job whose handler catches its own errors, and a cron that looks for stuck jobs: `job(name, handler, { onFailure })` |
| `status-wins` | 1.9.0 | A POST or DELETE route that sets `200`: see [From 1.8 to 1.9](#from-1-8-to-1-9) |
| `openapi-file` | 1.10.0 | A script that fetches and writes the OpenAPI document: `tmn openapi --out`, and `--check` in CI |

Read each place and change it by hand if the new API fits; a hint can be wrong, and nothing is changed for you. `tmn upgrade --codemods --yes` records these codemods in `temenos.lock.json` like the others, so they are shown until then.

## The AI kit

After upgrading, refresh the instructions your coding agent reads:

```bash
bunx temenos ai update
```

It shows the diff of `AGENTS.md` and the skills before it changes a file. Only the block between the `temenos:begin` and `temenos:end` markers is Temenos JS's; your own rules are never touched.

## Versions of Elysia and Bun

- Temenos JS supports a range of Elysia versions (a peer dependency). `tmn doctor` reports an Elysia that is outside it.
- Bun must be 1.2 or newer.

## Versions of the packages behind the plugins

Some plugins work on a package that your app installs itself, such as a database driver. Small updates (7.1 to 7.2) need nothing from Temenos JS. A new major version can break a plugin, so each plugin names the majors it was tested with:

| Plugin | Package | Works with |
|---|---|---|
| `@temenosjs/drizzle` | `drizzle-orm` | 0.45 |
| | `mysql2` | 3 |
| | `@libsql/client` | 0.10 to 0.18 |
| `@temenosjs/prisma` | `@prisma/orm-postgres` with `prisma` | 8 |
| | `@prisma/client` with `prisma` | 7 |
| `@temenosjs/kysely` | `kysely` | 0.28, 0.29 |
| `@temenosjs/mongodb` | `mongodb` | 6, 7, 8 |
| `@temenosjs/mongoose` | `mongoose` | 9 |
| `@temenosjs/typeorm` | `typeorm` | 1.1 and later 1.x |
| `@temenosjs/mikro-orm` | `@mikro-orm/postgresql` | 7.2 and later 7.x |
| `@temenosjs/sequelize` | `sequelize` | 6.37 and later 6.x |
| `@temenosjs/dynamodb` | `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb` | 3.1180 and later 3.x |
| `@temenosjs/better-auth` | `better-auth` | 1.7 and later 1.x |
| `@temenosjs/rabbitmq` | `amqplib` | 2.2 and later 2.x |
| `@temenosjs/smtp` | `nodemailer` | 7 to 11 |

Bun installs a major outside its plugin's range without a warning, so run `tmn doctor` after an update: `plugin-packages` names it. npm refuses to install it. Go back to the version in the table until a release of the plugin allows the new one. Temenos JS tries the newest version of every one of these packages each week.

- **MongoDB with Better Auth:** Better Auth itself accepts the MongoDB driver up to 7, so stay on `mongodb@7` when you use both.
- **libsql on a local file:** use `@libsql/client` 0.18. Before it, a transaction can fail to commit with `SQLITE_BUSY` while another query reads.
- **Prisma 7 and 8** are different: 8 has no generated client, and queries are written another way. The plugin works with both. An app on 7 stays on it with `prisma@7`; a plain `bun add -d prisma` installs 8. See [Prisma 7](/guides/database#prisma-7).

## What each release changed

The [Changelog](/reference/changelog) lists every release: what was added, what changed and what needs your attention. Breaking changes are called out at the top of a release.

## From 1.15 to 1.16

A security release. **Every app should update,** and update the `@temenosjs/*` packages with it: some fixes are in the plugins. Read the table first, because some defaults are stricter.

| You have | What changed | What to do |
|---|---|---|
| [A schema per tenant](/guides/multi-tenancy) (`drizzle(db, { tenant: { schema } })`) | `public` is no longer searched after the tenant's schema | For tables every tenant shares, add `sharedSchemas: ['public']` (the earlier behaviour), or move them to a schema of their own and name that |
| [`resource()`](/guides/resource) in an app with tenants | It filters by tenant on every database. On a table with a `tenant_id` column, a request without a tenant finds no rows. A table without the column is refused when the request has a tenant, unless each tenant has its own schema | Add the column, or `shared: true` for a table every tenant shares |
| `SERVICE_SECRET` with [jobs](/guides/jobs) or [sagas](/guides/microservices#sagas) | A job's tenant and a saga step's reply must be signed | Update the workers first. While old and new versions run together, set `JOBS_UNSIGNED_TENANT_UNTIL` and `SAGAS_UNSIGNED_REPLIES_UNTIL` to a time shortly after the deploy |
| A named service in production | It does not start without a strong `SERVICE_SECRET` | `openssl rand -hex 32`, the same value in every service |
| [`oauth()`](/guides/oauth) in production | It does not start without `APP_URL` or `baseUrl` | Set `APP_URL` to the public address |
| A token for `/metrics` or another ops route | Under 8 characters, the app does not start | Use a longer one: `openssl rand -hex 32` |
| [Realtime](/guides/realtime) and [WebSockets](/guides/websockets) | Connections close when their login expires. One user can have 100 sockets on an instance. Rooms outside a tenant have a new key | Let the client connect again. During a rolling deploy, old and new instances do not share those rooms |
| [Mail](/guides/mail) to several people | A comma-separated string is no longer read as a list | Pass an array |
| [Tracing](/guides/tracing) | A `traceparent` from outside is not continued | If only your own gateway or mesh reaches the app, set `trustIncomingTrace: true` |
| An [`http`](/guides/http) client with a `baseUrl` | A path that leaves the base address is refused, and a redirect to another origin goes without your headers | Use a separate client for the other origin |
| [Storage](/guides/storage) keys with `.` or `..` parts, a leading `/` or a backslash | Refused with `400 INVALID_STORAGE_KEY` | Store files under plain keys |
| A site with `apiProxy()` behind a proxy that changes `Host` | The visitor's own `X-Forwarded-Host` is not trusted | Set `TRUST_PROXY` on the site, or add the site to `cors.origins` |
| Production Compose files from `tmn gen infra` | Each service has its own database password, and Redis and the broker have one too | Generate again, fill in the new values, and follow [the CLI guide](/guides/cli) for a stack that already runs |
| Images built from generated files | They no longer hold other services, `.npmrc` or key files. A `*.pem` or `*.key` file the app needs has to be allowed in `.dockerignore` (`!path`) | Build again. If an old image held real secrets, change them and delete the image |
| `@temenosjs/better-auth` or `@temenosjs/opentelemetry` | They need `temenos` 1.16 | Update them together |

New in 1.16:

- [`realtime.disconnect({ userId })`](/guides/websockets) ends a user's sockets and streams on every instance, for a logout, a ban or a new role. Better Auth's sign-out and admin actions do it for you.
- An installed `tmn` runs the version of `temenos` your app has. Update it once with `bun add -g temenos@latest`.
- Faster inserts, queries and cached reads, with nothing to change.

## 1.15.1

A security release. Update if your app uses [sagas](/guides/microservices#sagas): from 1.2.0 to 1.15.0 a request from outside could, in some apps, have an event taken as the answer a saga step waits for.

| You have | What changed | What to do |
|---|---|---|
| Sagas | An `x-request-id` that names a saga step is kept only on a call from another service of the system | Update. Nothing to change in code |
| `verifyWebhook('paypal')` or `@temenosjs/paypal` | A delivery signed more than four days ago is refused | Nothing. To accept a delivery you send again by hand later than that, raise `tolerance` |
| A site connected with `tmn client`, reached with no proxy in front | New route files give the API the visitor's address | In a route file written by 1.15.0, add [the one line](/guides/frontend) |
| `search.query()` with filter values from a request | A value that is not text, a number, a boolean, a list of those or a range is refused | Pass values of those shapes |

## From 1.14 to 1.15

The framework is now called **Temenos JS**. Only the name in the docs and messages changed: the packages (`temenos`, `@temenosjs/*`), the `tmn` command and every import stay the same.

| You have | What changed | What to do |
|---|---|---|
| Any app | The log warns, by default, about a query over 500 ms, a request that runs the same query 10 times or more, and an event loop blocked for 200 ms or longer | Expect new `warn` lines, and check alerts that count them. Change or turn off with [`logger: { queries, blockedMs }`](/guides/logging) |
| [Rate limits](/guides/rate-limiting) by address | An IPv6 address is counted by its `/64`, the block one connection is given | Nothing. `currentRequest().ip` is still the whole address |
| `verifyWebhook('github')`, `verifyWebhook('razorpay')` or `@temenosjs/razorpay` | A delivery is remembered by its signature, not by the id in its header. The same signed body is refused for 24 hours, whatever id comes with it | Nothing. In tests, send a different body for each delivery |
| [`runWithContext(app, fn)`](/guides/request-context) | It throws the error of a plugin that cannot start, and does not run `fn`. Before, `fn` ran without that plugin | Fix the setting the error names |
| `cache.wrap()` | Callers that ask for the same missing key at the same moment share one computation per instance | Nothing |
| `@temenosjs/drizzle`, `@temenosjs/kysely`, `@temenosjs/prisma` or `@temenosjs/mongodb` | They need `temenos` 1.15 | Update them together |
| `@temenosjs/rabbitmq` | It needs `amqplib` 2.2 or later. Older versions were accepted, but the plugin could not reconnect with them, or never connected | `bun add amqplib@latest` |
| A driver or client newer or older than the plugin was tested with | `tmn doctor` warns about it (`plugin-packages`) | See [the versions that work](#versions-of-the-packages-behind-the-plugins) |
| Prisma 7 | The plugin also supports Prisma 8. `tmn add prisma` sets up new apps with 8 | Nothing: stay on `prisma@7`, or [move when you like](/guides/database#prisma-7) |

New in 1.15, all opt-in:

- [Connect a site](/guides/frontend) with `tmn client ../web`: a typed client and login cookies for Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart and Vite. When a CDN or a load balancer stands in front of the site, set `TRUST_PROXY=1` on the **site** as well as on the API, or every visitor shares one address in rate limits.
- Five more [databases and ORMs](/guides/database): Mongoose, TypeORM, MikroORM, Sequelize and DynamoDB. Better Auth works [with Prisma and MongoDB](/guides/better-auth-databases).
- Five more [email providers](/guides/mail): SendGrid, Amazon SES, Postmark, Mailgun and Brevo.
- Five more [payment providers](/guides/payments): PayPal, Paddle, Mollie, Cashfree and Paystack.
- A [production checklist](/guides/production-checklist), and `/heap` to find a memory leak. It is off by default and needs a `HEAP_TOKEN` of at least 32 characters (`openssl rand -hex 32`).

## From 1.13 to 1.14

| You have | What changed | What to do |
|---|---|---|
| The [user dashboard](/guides/user-dashboard) and an [audit log](/guides/audit-log) table | What administrators do on the dashboard is written to the audit log, in one transaction with the change | Nothing. If the audit table has not been migrated yet, do that first: a change whose entry cannot be written is undone |
| `@temenosjs/better-auth` or `@temenosjs/jobs-dashboard` | They need `temenos` 1.14 | Update them together |
| `@temenosjs/bullmq` | Workers keep two small counts a minute for each job name in Redis, for a day | Nothing |
| The [job dashboard](/guides/jobs-dashboard) on BullMQ or pg-boss | The chart of the last day needs the new version of `@temenosjs/bullmq` or `@temenosjs/pg-boss`. On BullMQ it starts empty and fills from the upgrade on | Update the queue plugin too |
| `@temenosjs/prisma`, `@temenosjs/kysely`, `@temenosjs/mongodb` | They need `temenos` 1.13 | Update them together |
| Something that reads your log lines | A value that writes itself as JSON (`Decimal`, `ObjectId`, `URL`) is logged as its text, not as its inner fields | Nothing, or adjust a query on those fields |

New in 1.14:

- The audit log with [Prisma, Kysely and MongoDB](/guides/audit-log#other-databases), when you turn it on.
- `background.history()`: how many jobs finished and failed over the last hours, for [a page of your own](/guides/jobs-dashboard).
- The user dashboard has new [sign-in pages](/guides/user-dashboard), with every sign-in method your Better Auth config has and "Forgot password?". The link in "Send password reset mail" now opens a page to choose a new password; before, it ended on an error page unless your app built its own address.

## From 1.12 to 1.13

| You have | What changed | What to do |
|---|---|---|
| `@temenosjs/stripe`, and Stripe subscriptions you built yourself on the plugin's webhook | A Checkout session with `mode=subscription` no longer emits `PaymentSucceeded` or `PaymentFailed` | Move to [`subscriptions`](/guides/subscriptions), or listen to Stripe's events on [a webhook route](/guides/webhooks) of your own |
| Tests that compare the whole data of a payment event | `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded` also carry `provider` | Add it, or compare with `toMatchObject` |
| `@temenosjs/stripe` or `@temenosjs/razorpay` | They need `temenos` 1.13 | Update them together |
| An outbox table (`outboxTable()`) | Delivered rows older than 7 days are deleted, starting a minute or two after the app starts. Waiting events and dead letters stay | Nothing, or before upgrading `createApp({ outbox: { keep: '90d' } })` (`false` keeps every row, as before). A cleanup job of your own can go |
| `@temenosjs/bullmq` | `queue.add` throws after 2 seconds while Redis is away, where it used to wait. Inside `transaction()` with an outbox table the job is kept and queued later. The plugin opens one more Redis connection per instance | Nothing, or `bullmq({ timeout })` in milliseconds. Count the extra connection if your Redis plan limits them |
| `@temenosjs/bullmq` and `cron()` | A run that fails is tried again, 3 tries in all. Only the last 20 finished and 1000 failed runs of each cron are kept in Redis | Make the handler safe to repeat |
| A database plugin (`drizzle`, `kysely`, `prisma`, `mongodb`) | The outbox clean-up, the job dashboard and (drizzle) the audit log and notifications need its new version, which needs `temenos` 1.13 | Update them together |
| A `Flags` provider you wrote | `FlagsProvider.evaluate` also gets the declared default, and `Flags` is no longer experimental | Use the default when your service has no value; test it with `flagsContract` |

New in 1.13, all opt-in: [subscriptions](/guides/subscriptions), [outgoing webhooks](/guides/outgoing-webhooks), the [audit log](/guides/audit-log), [notifications](/guides/notifications) with push by `@temenosjs/web-push` or `@temenosjs/fcm`, the [job dashboard](/guides/jobs-dashboard), the [user dashboard](/guides/user-dashboard), and [feature flags](/guides/flags) from PostHog or LaunchDarkly. The audit log and notifications need tables of their own, so they need a migration when you turn them on.

## From 1.8 to 1.9

1.9 changes one behaviour on purpose: **a status the handler chose always wins**. Before, a POST
answered `201` and a DELETE `204` even when the handler set another status.

| You have | 1.8 answered | 1.9 answers |
|---|---|---|
| A POST that sets `set.status = 200` (or returns `status(200, value)`) | `201` | `200` |
| A DELETE that sets `set.status = 200` | `204` | `200` |
| A POST or DELETE that chooses nothing | `201` / `204` | `201` / `204` (unchanged) |

What to check:

- **Tests** that expect `201` from such a POST now see `200`. Search for `set.status = 200` and
  `status(200` in POST handlers and update the tests (or drop the line, if `201` was right).
- **Clients** that check for exactly `201` (instead of any `2xx`) on those routes.
- **Idempotency**: a repeated request with the same `Idempotency-Key` replays the status the handler
  chose, so the replay is `200` too.
- **The OpenAPI document** does not change with this. (1.9.1 drops filler `"default": 0`
  entries from it, so a committed `openapi.json` differs after the upgrade: regenerate it with
  `tmn openapi`. From 1.10, `tmn openapi --check` in CI fails the build on a stale file.)

No codemod changes it: the line is already what you meant, only the answer changed. The `status-wins` codemod lists the routes that set `200` (see [Worth a look](#worth-a-look-new-apis-and-changed-behaviour)).

## From 0.3 to 1.0

1.0 changes no API: an app on 0.3.2 runs on 1.0 as it is. Only the version ranges change, because `^0` never installs 1.0:

```bash
bun add temenos@latest @temenosjs/drizzle@latest ...   # every Temenos JS package you use
bunx temenos doctor
```

A plugin you wrote declares `temenos: '^1'` in `definePlugin` and `"temenos": "^1"` as its peer dependency.

## From 0.2 to 0.3

0.3 is the API that 1.0 freezes. Most apps need nothing beyond the usual upgrade. Check these:

| You use | Change | Done for you? |
|---|---|---|
| `database` from `@temenosjs/mongodb` | It is now `mongoDatabase` | Yes: the `mongodb-database-rename` codemod changes the import to `mongoDatabase as database` |
| `sasUrl`, `sharedKey` (azure-blob), `encodePath`, `signedUrl` (gcs), `retryDelayMs`, `TIERS` (rabbitmq), `retryDelayMs`, `queueName` (sqs), `kyselyClassifier`, `prismaClassifier`, `mongoClassifier` | Removed: they were internal. Use `storage.signedUrl()` for links | No: remove the import |
| A `webhook` option built by hand (`{ provider, check, release }`) | Use `verifyWebhook()`. For a secret known only later, pass a function: `verifyWebhook('stripe', () => secret)` | No |
| `import type { Static } from '@sinclair/typebox'` | Still works; `import type { Static } from 'temenos'` is now available and preferred | Not needed |

New and optional:
- `ttl` (cache), `expiresIn` (storage) and `heartbeat` (realtime) accept a duration such as `'10m'`. Numbers still mean seconds.
- `http.create()` is typed (`HttpClient`), so a mistyped method is a compile error.
- The `Flags` and `Realtime` provider contracts are experimental, which matters only if you write a provider for them. `flags.*` and `realtime.*` in apps are stable. (`Flags` is stable since 1.13.)

Every public type is listed in the repository's `api/` folder. A change there is visible in the release's pull request.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `plugin-versions` warns | A `@temenosjs/*` plugin was made for another `temenos` release | Update them together |
| Every codemod shows as pending | `temenos.lock.json` is missing or not committed | Run `tmn upgrade --codemods`; codemods leave up-to-date code alone, then commit the lock file |
| A codemod fails | The file is in a shape the codemod cannot edit | Nothing was changed; make the edit by hand as the release notes say |

## Related

- [The `tmn upgrade` command](/guides/cli)
- [Changelog](/reference/changelog)
- [Build with AI](/guides/build-with-ai)
