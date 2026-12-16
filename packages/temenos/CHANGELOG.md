# temenos

## 1.0.0

### Major Changes

- Temenos 1.0. The public API is frozen (ADR-096): nothing breaks from 0.3.2, and a breaking change from here on needs a new major version. Moving from 0.3: `bun add temenos@latest` and each `@temenosjs/*` package you use (see Upgrading).

## 1.0.0-rc.0

### Major Changes

- Release candidate for 1.0. The public API is frozen (ADR-096): no breaking changes from 0.3.2, and from 1.0 on a breaking change needs a new major version. Try it with `bun add temenos@next`.
- `tmn new`, `tmn add` and `tmn new plugin` write the major version of `tmn` itself (`^1`, or `^1.0.0-0` from a prerelease) instead of `^0`, and every official plugin declares `temenos: '^1'`. Moving from 0.3: `bun add temenos@next` and each `@temenosjs/*` package `@next` (see Upgrading).

## 0.3.2

### Patch Changes

- 956001a: `tmn <command> --help` now prints worked examples after the flags, and `tmn --help` points to them.
- e5081df: `tmn` looks better at a terminal: colour, grouped `tmn --help`, aligned flags, arrow-key questions, a spinner for `bun install`, marks and a count for `tmn doctor`, coloured `tmn routes` and diffs, and "Did you mean" for a mistyped command. Pipes, CI, `NO_COLOR` and `--json` get the same plain output as before.
- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.

## 0.3.1

### Patch Changes

- 83836a7: `ErrorBody` (the body of a documented error) is exported, so a `.d.ts` can be written for exported routes that use `errors`. Before, a plugin or service built with `declaration: true` failed with TS2883 (ADR-097). `SpanOptions` has an optional `headers`: a `Tracing` provider's `span()` then continues the trace in a message's headers instead of the current one, in its own context, so one message's trace never leaks into the next (ADR-101). `@temenosjs/opentelemetry` supports it.
- 3d1a933: The README on npm is the full one, and its links point to the docs site instead of paths that only work in the repository.

## 0.3.0

### Minor Changes

- c7755b8: The 1.0 API review (design/API-REVIEW.md, ADR-096).
  
  Breaking:
  - `@temenosjs/mongodb`: `database()` is now `mongoDatabase()`, so it is no longer confused with `database` from `temenos`. Change `import { database } from '@temenosjs/mongodb'` to `import { mongoDatabase } from '@temenosjs/mongodb'`.
  - `WebhookGuard` has only `provider`. Its `check` and `release` were internal. A guard can only come from `verifyWebhook()`.
  - Helpers that were exported only for tests are removed: `sasUrl` and `sharedKey` (azure-blob), `encodePath` and `signedUrl` (gcs), `retryDelayMs` and `TIERS` (rabbitmq), `retryDelayMs` and `queueName` (sqs), `kyselyClassifier`, `prismaClassifier` and `mongoClassifier`.
  
  Added:
  - `verifyWebhook(provider, () => secret)`: a secret read on the first delivery, for plugins that learn it when they start. Stripe and Razorpay use it instead of building a guard by hand.
  - The types `Static`, `JobRetryOptions`, `MailAddressing`, `MailMessage`, `DatabaseOptions`, `HttpClient` and `CircuitState` from `temenos`, and `Prompter` from `temenos/cli`. `http.create()` now returns `HttpClient` instead of `any`.
  - `cache.set`, `cache.wrap` and `cache.increment` take `ttl` as a `Duration` (`'10m'`), as do `storage.signedUrl` and `storage.presignUpload` for `expiresIn`, and `realtime.stream` for `heartbeat`. Numbers still mean seconds.
  - The `Flags` and `Realtime` provider contracts are marked experimental until a provider package ships.

### Patch Changes

- ec8055d: A cron scheduled more often than every 5 seconds runs on schedule when a database plugin gives it a lock. The lock was kept 5 seconds after each occurrence (to cover clock skew between instances), so a cron set to every second ran about every 6 seconds. The hold now ends shortly before the next occurrence when that comes sooner; each occurrence still runs on one instance, as long as the instances' clocks agree to within the hold.
- 0aec38b: Faster request path. Log lines go to standard output once per turn of the event loop instead of one write per line (outside `NODE_ENV=test`): with `info` logs into a pipe, an empty GET serves 50 to 65 % more requests per second. Lines stay whole and in order, an `error` line is written at once, and what is buffered at exit (a crash included) is written before the process ends; the old one-write-per-line logger could drop up to half of its last lines at `process.exit` when the log pipe was full. The request-logging hook no longer makes every request's outer handler async, and a plugin that has started no longer builds a promise on every request.

## 0.2.0

### Minor Changes

- Apps made by `tmn new` run through `tmn`: the `dev`, `build` and `start` scripts are `tmn dev`, `tmn build` and `tmn start`, so development runs with `NODE_ENV=development` and the project's tools, and `start` runs the bundle in production mode. With `--auth better-auth` the `user` table has a `role` column (default `member`) declared in Better Auth's `user.additionalFields` with `input: false`, so `role` routes work without extra wiring.
- A plugin whose `setup` or `onStart` throws when the server starts listening now stops the app: the error is logged with the plugin's name, the plugins that started are stopped, and the process exits with code 1. Before, `listen()` did not wait for plugins, so the failure was an unhandled rejection and the server kept answering 500 to every request, `/health` included.
- d134faa: `tmn new` writes a `Dockerfile` and a `.dockerignore`: a multi-stage build on `oven/bun:1.4-slim` that bundles the app with `tmn build`, installs only production dependencies, runs as the `bun` user with `NODE_ENV=production`, checks `/health` in a `HEALTHCHECK`, and lets `docker stop` reach the app's graceful shutdown. With SQLite it keeps the database file on a volume. `tmn db migrate` runs inside the image.
- f62823e: Development tools (ADR-093, ADR-094). `temenos/cli` exports `describeEnv(cwd, { values })`, which lists every environment variable of the app and its plugins with owner, type, default, source and whether a start would accept it (secret values never leave the inspecting process; an invalid environment is reported instead of exiting), and `defineTool` for packages named in the new `tools` setting of `temenos.config.ts`: their commands are top-level (`tmn env`), and `tmn dev` runs their `dev` hook with `restart()`. `tmn add devtools` adds `@temenosjs/devtools`. `tmn dev` and the commands that load the app no longer pass the dotenv values `tmn` itself loaded to the app as shell variables, so a changed `.env.local` is read again when the app restarts.

- Safer generators and checks, from the AI kit evaluation. `tmn gen resource` writes `access` with every write (`create`, `update`, `delete`) for `admin` and list and view for any login; before, any logged-in user could create and update. `tmn gen module` exports the module's schema from `src/database/schema.ts` in a Drizzle app, so a table added to it later is no longer silently left out of `tmn db generate`. `tmn doctor` has a `module-loops` warning for two modules that depend on each other without a file-level import cycle, and `tmn graph` no longer counts test files as a module's dependencies.
- The OpenAPI document at `/docs/json` (and `tmn openapi`) lists a prefix's root route as `/books`, the path clients call and `tmn routes` shows, instead of `/books/`.

### Patch Changes

- `tmn` finds a tool named in `tools` of `temenos.config.ts` when it is an installed ESM-only package. It used `require.resolve`, which ignores an `exports` map with only an `import` condition, so `@temenosjs/devtools` as installed from npm was reported as not installed and `tmn env` was an unknown command.
- `tmn doctor`'s `plugin-versions` check compares each plugin's `temenos` peer range with the installed `temenos`, instead of requiring the same minor version. Plugins are versioned on their own (this release is `temenos` 0.2.0 with plugins at 0.1.1), so every app would have been warned.
- A route with a `params` schema (including every `resource()` view, update and delete) answered `500` when the app was served by `listen()` on Bun 1.4: Bun's router gives path params that Elysia's schema defaults cannot redefine (elysiajs/elysia#2045). The params are now copied into a plain object before validation. Tests that call `app.handle()` never went through Bun's router, so they did not see it.
- The published build now reads `NODE_ENV` when the app runs. `bun build` had replaced `process.env.NODE_ENV` with `"development"`, so in 0.1.0 every production behaviour was off in the package: error responses carried stacks, `/docs` stayed on, the CORS `'*'` with credentials check, the HSTS header and the refusal of fake mail, SMS and storage never applied. `tmn build` keeps it a run-time lookup in the app's bundle too, and `tmn build --binary` runs as production unless the host sets `NODE_ENV`.
- 062b536: Faster request path, with no change in behaviour: requests without an `Idempotency-Key` and apps without an auth provider no longer build a promise per request; request logs redact and scrub less work per line; security headers are copied in one step; the logger and plugin registry are kept on the request context instead of a `WeakMap` entry per request. About 14% more requests per second on a GET and 18% on a validated POST over a socket. The Redis and memcached caches now clear each command's timeout timer as soon as the command answers.

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.
