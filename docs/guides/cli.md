# The `tmn` command line

`tmn` writes the code that is the same in every Temenos JS app, so you only write your rules. It creates the
app, puts each new module, job, event and error in the place the structure expects, wires plugins into
`src/app.ts`, writes and applies migrations, and checks the project before you ship it. What it writes is
plain code you own and can read: nothing is hidden behind it.

## Install it

```bash
bun add -g temenos     # once per computer
tmn --version
```

`tmn` now works in every folder. Inside an app it runs the app's own version of `temenos`; `tmn new` uses the one
you installed, which `bun add -g temenos@latest` updates. Without a global install, run
`bunx temenos new <folder>` to create an app and `bunx temenos <command>` inside it: the form for CI and
shared scripts. [Install the `tmn` command](/guides/installation) has the details.

## Why use it

- **The structure stays right.** A module made by `tmn gen` has the four files the rules ask for, is
  mounted in `src/app.ts` and has a test. `tmn doctor` then checks that it stays that way.
- **Less typing, fewer mistakes.** `tmn add resend` adds the package, the `.use(...)`, the env variables
  and `.env.example` in one step, and shows every change before it makes it.
- **Safe to run.** Nothing is overwritten: a file that exists is left alone, and a file it cannot edit
  safely makes it stop and tell you the line to add yourself.
- **Made for scripts and agents too.** Every question is also a flag, `--json` gives one answer to read,
  and `tmn mcp` lets an AI agent call the same commands.

## A typical session

```bash
tmn new library-api --database postgres --auth jwt --yes --install   # 1. create the app
cd library-api && cp .env.example .env    # fill in JWT_SECRET; Postgres must be running

tmn gen resource books                    # 2. a table, CRUD routes and a test
tmn gen module loans                      #    an empty module for your own rules
tmn gen error LOAN_OVERDUE --module loans --status 409
tmn gen job send-reminder --module loans

tmn db generate && tmn db migrate         # 3. the tables, in the database
tmn add resend                            # 4. a provider: mail through Resend

tmn dev                                   # 5. run it; restarts when a file changes
tmn test                                  # 6. test it
tmn routes                                #    who may call what
tmn doctor                                # 7. check it, then build for production
tmn build --binary
```

The [CLI reference](/reference/cli) has examples for every command, and `tmn <command> --help` prints
the same ones in your terminal.

```
tmn <command> [arguments] [flags]
```

## `tmn new <folder>`

Creates an app: the fixed layout, the plugins you choose wired into `src/app.ts`, an env schema, a
`.env.example`, a test that boots the app and checks `/health`, and a `Dockerfile` with its `.dockerignore`
([Deploy to production](/guides/deployment#docker)).

```bash
tmn new library-api            # asks, on a terminal
tmn new library-api --yes      # takes every default, no questions
tmn new library-api --database postgres --auth jwt --queue none --mail resend --json
```

| Question | Flag | Choices (default first) |
|---|---|---|
| Database | `--database` | `postgres`, `mysql` (MySQL 8+ or MariaDB 10.6+), `sqlite` (all through Drizzle), `none` |
| Authentication | `--auth` | `better-auth`, `jwt`, `oauth` (Google, GitHub), `api-keys` (needs a database), `none` |
| Background jobs | `--queue` | `pg-boss`, `bullmq`, `none` |
| Cache | `--cache` | `none`, `redis`, `memcached` |
| Email | `--mail` | `none`, `resend`, `sendgrid`, `ses`, `postmark`, `mailgun`, `brevo`, `smtp` |
| Schema library | `--validation` | `typebox`, `zod` |
| API reference at `/docs` | `--docs` / `--no-docs` | on |
| AI kit (see `tmn ai`) | `--no-ai` skips it | installed |

- `pg-boss` runs on Postgres only: with `--database mysql` or `sqlite` it is not offered, the queue defaults to `none` (jobs in memory), and asking for it is an error. Use `--queue bullmq` for durable jobs there. `tmn add drizzle --database mysql|sqlite` adds the same to an existing app, and `tmn gen resource`, `tmn db` and `tmn doctor` follow the database the app uses (`tmn doctor` explains what differs: queue, cron lock, SQLite write locking).
- `tmn add prisma` (instead of `drizzle`) sets the app up for Prisma 8; `tmn db generate|migrate|studio` then run [Prisma's commands](/guides/database#prisma) (those of Prisma 7 in an app that uses it), and `tmn gen resource` and `tmn db seed` say they are Drizzle only.
- `tmn add mongodb` sets the app up for MongoDB; it has no schema or migrations, so `tmn db` and `tmn gen resource` say so.
- `tmn add mongoose` does the same with Mongoose models.
- `tmn add typeorm` sets the app up for TypeORM; `tmn db` names TypeORM's own commands for migrations.
- `tmn add mikro-orm` does the same for MikroORM, and `tmn add sequelize` for Sequelize, with a script that runs migrations.
- `tmn add dynamodb` sets the app up for DynamoDB, with a script that makes the tables on DynamoDB Local; `tmn db` and `tmn gen resource` do not apply.
- `tmn add kysely` sets the app up for Kysely; it has no migration tool, so `tmn db` and `tmn gen resource` say so.
- `better-auth` and `pg-boss` need a database; they are not offered without one, and asking for them with
  `--database none` is an error. Choosing `--database none` makes the defaults for both `none`.
- Only what you choose is written: no unused plugin, env variable or file.
- The folder name is the app name (lower-case letters, digits, `-`). A folder that has files in it is refused.
- `git init` runs unless you pass `--no-git` (or the folder is already inside a repository).
  `bun install` runs only with `--install`.
- The AI kit is installed unless you pass `--no-ai`: `AGENTS.md`, `CLAUDE.md`, and the skills in `.agents/skills`.
- With `--json` the answer is `{ name, dir, answers, files, git, installed, nextSteps }`.

The generated `src/modules/` is empty: add the first feature with `tmn gen resource <name>` or
`tmn gen module <name>`. The files come from templates that ship in the package (`templates/new`); `tmn eject templates` will copy
them out so you can change them.

For a Better Auth app the tables are in `src/auth/schema.ts`; `tmn db generate` and `tmn db migrate`
create them in the database.

## `tmn gen`

Adds to an existing app, in the places the module rules put things. Run it inside the project.

| Command | Does |
|---|---|
| `tmn gen module <name>` | The four files in `src/modules/<name>/` and `.use(<name>Routes)` in `src/app.ts`; in a Drizzle app, add a table you write in the schema file to `src/database/schema.ts` too (`export { fines } from '../modules/fines/fines.schema'`): only tables go there, never the module's API shapes, and `tmn db generate` stops until it is exported |
| `tmn gen resource <name>` | The same four files with a Drizzle table and a `resource()` (needs a database); the table is exported from `src/database/schema.ts`. `access` starts with list and view for any login and every write for `admin`: open writes deliberately |
| `tmn gen job <name> --module <m>` | A `job()` at the end of the module's service file, `.use()`d by the module's routes |
| `tmn gen event <name> --module <m>` | An `event()` in the module's schema file (`loan.created` → `LoanCreated`) |
| `tmn gen error <CODE> --module <m> [--status 409] [--message "..."]` | An entry in the module's `errors({ ... })`, created the first time |
| `tmn gen socket <name>` | A live room over WebSockets in `src/modules/<name>/`: a channel in the schema, `<name>.socket.ts` (rooms, presence, a message limit), a test, and `.use()` in `src/app.ts`. Adds to the module when it exists. See [WebSocket apps](/guides/websockets) |
| `tmn gen guard <name>` | `src/common/guards/<name>.ts`: a function that throws when a request must not go on, used as `beforeHandle`, with a test |

The edits to existing files are made on the syntax tree, not by searching text: `src/app.ts` must still be
`export const app = createApp(...)` followed by `.use(...)` calls. When a file is not in a shape that can be
edited safely, `tmn gen` writes nothing and tells you the exact line to add by hand (`CANNOT_EDIT`). A file or
entry that already exists is `EXISTS`, never overwritten. Names are used as given: `loans` gives `loansRoutes`
and the prefix `/loans`.

With `--json` the answer is `{ kind, name, created, changed, notes }`.

The templates behind the generators are in `templates/gen/` in the package.

## `tmn add` and `tmn remove`

```bash
tmn add resend           # shows what changes, asks, then does it
tmn add resend --yes     # no question
tmn remove resend
```

`tmn add <plugin>` knows every [official plugin](/reference/plugins) by its short name (`resend`, `redis`, `stripe`, `s3`,
`drizzle`, ...; `tmn add --help` lists them all). It first prints a preview: what the plugin provides, the routes, tables and
env variables it brings, and every file it will change. Then:

- on a terminal it asks `y/n`;
- without a terminal, or with `--json`, it applies nothing unless you pass `--yes` (the answer has
  `applied: false` and the list of changes, so a script or an agent can look first).

What it changes: `package.json` (the package and what it needs, as the major version of `tmn` itself for `@temenosjs/*`, such as `^1`), `src/app.ts` (the
import and the `.use(...)`, placed before your modules; `sentry` and `opentelemetry` go first), `src/config/env.ts` and
`.env.example` for the variables the plugin needs, and, for `drizzle`, `better-auth` and `jwt`, the same files
`tmn new` writes (never over a file that exists). `bun install` runs afterwards unless you pass `--no-install`.

| Code | Meaning |
|---|---|
| `NEEDS_PLUGIN` | It needs another plugin first (`pg-boss` needs `drizzle`; `better-auth` needs `drizzle`, `prisma` or `mongodb`) |
| `CONFLICT` | Another plugin already provides that contract (one queue, one cache, ...): remove it first |
| `ALREADY_ADDED` / `NOT_ADDED` | Nothing to do |
| `IN_USE` | (`remove`) another plugin needs it, or code in `src/` still imports its package; `--force` skips the second check |
| `CANNOT_EDIT` | `src/app.ts` or `env.ts` is not in a shape that can be edited safely: nothing is written |
| `UNKNOWN_PLUGIN` | Not an official plugin: install a community plugin with `bun add` and `.use()` it yourself |

`tmn remove` takes out the `.use(...)`, the import, the package, and the env variables that no remaining plugin
needs. It leaves files you may have edited (`src/database/db.ts`, `src/auth/`) and says which.

## `tmn dev`, `tmn build`, `tmn start`, `tmn test`

| Command | Does |
|---|---|
| `tmn dev` | Runs the entry with `bun --watch` and `NODE_ENV=development`: the server restarts when a file changes |
| `tmn build` | Bundles the entry into `dist/<entry name>.js` (`bun build --target bun`); packages stay in `node_modules`, so deploy with `bun install --production` |
| `tmn start` | Runs `dist/<entry name>.js` with `NODE_ENV=production`; with no bundle it runs the source and says so. Run `tmn build` again after changing code: `start` does not rebuild |
| `tmn build --binary` | Compiles one executable, `dist/<app name>` (`--outfile <path>` to put it elsewhere, `--target bun-linux-x64` and the other Bun targets to build for another platform). It needs no Bun and no `node_modules` on the server |
| `tmn test [files] [-- <flags>]` | `bun test` in the project folder; flags for Bun go after `--` |

`dev` and `start` pass Ctrl+C and the stop signal on to the app, so its graceful shutdown runs, and they exit
with the app's exit code. They run until stopped, so `--json` is refused for them. With `--json`, `build`
answers `{ entry, output, binary, bytes }` and `test` collects Bun's output into the answer (a failing test run
is `COMMAND_FAILED`). The environment is read as usual: `.env` for `dev` and `start`, the host's variables and a
`.env` in the folder it starts from for a binary (the project's `.env` is not built into it). A binary runs with
`NODE_ENV=production` unless the host sets `NODE_ENV`.

## `tmn client`

Connects a site to the API. [Connect a site](/guides/frontend) explains the files.

| Command | Does |
|---|---|
| `tmn client <folder> [--kit <name>] [--force]` | Finds the kit in the site's `package.json` (`next`, `tanstack-start`, `tanstack-start-solid`, `astro`, `sveltekit`, `nuxt`, `react-router`, `solid-start`, `vite`; `--kit` says it yourself, `other` for any other), writes the typed client, the `/api` route and the API's types, adds the packages, and lists the types file in `clients` of `temenos.config.ts`. A file that is there and differs is kept unless `--force` |
| `tmn client` | Writes the types of every site in `clients` again. `tmn dev` does this when a route changes |
| `tmn client --check` | Writes nothing and fails (`CLIENT_OUTDATED`) when a types file does not match the routes: for CI |
| `tmn client --out <file>` | Only the types, to one file: for a site in another repository |

It reads types with the project's own TypeScript and runs none of your code, so it needs no `.env` and no database.

## `tmn routes`, `tmn doctor`, `tmn graph`, `tmn openapi`

These read the project; none of them changes it (except `openapi`, which writes one file unless `--check`).

| Command | Does |
|---|---|
| `tmn routes [--all] [--tag <name>]` | A table of every route: method, path, who may call it (`public`, `login`, `role admin,member`), which inputs it validates, and the documented error statuses. `--all` adds the hidden routes (`/health`, `/ready`, the API reference); `--tag` shows one module |
| `tmn openapi [--out <file>] [--check]` | Writes the OpenAPI document to `openapi.json` (or `--out`). `--check` writes nothing and fails (exit 1, `OPENAPI_OUTDATED`, or `OPENAPI_MISSING` with no file) when the committed file differs from what the app serves, listing the operations added (`+`), removed (`-`) and changed (`~`): run it in CI when a client is generated from the committed file. The API reference must be on: with `docs: { enabled: false }` it answers `DOCS_DISABLED` |
| `tmn graph [--mermaid]` | Which module imports which (read from the source; test files do not count), and any loop between modules. `--mermaid` prints a flowchart |
| `tmn doctor [--static]` | Checks the module rules, circular imports, the Elysia version and the official plugins' versions, then loads the app and calls `/ready`. `--static` reads the source only |

`routes` and `openapi` load your app in a separate Bun process started in the project folder, so `.env` is
read as it is for `tmn start`, and a missing environment value shows up as `APP_FAILED` with the app's own
message. The app file must export `app` (setting `app` in `temenos.config.ts`).

`doctor` checks, one line each:

- `module-files`: every folder in `src/modules/` has exactly `<name>.schema.ts`, `.service.ts`, `.routes.ts` and `.test.ts`.
- `routes-no-database`: no routes file imports `drizzle-orm`, `database/` or `db.ts`.
- `module-imports`: a module imports another module's `*.service.ts` or `*.schema.ts` only, never its routes.
- `circular-imports`: no loop among the files of `src/` (`import type` is ignored: it leaves no import behind).
- `module-loops` (a warning): no two modules depend on each other, even without a file-level loop, for example `fines.schema` importing `loans.schema` while `loans.service` imports `fines.service`. Make the dependency go one way: react with an event, or keep the tables in one module.
- `elysia-version` and `plugin-versions`: the installed Elysia fits temenos's range, and each `@temenosjs/*` plugin's `temenos` peer range includes the installed `temenos`.
- `plugin-packages` (a warning): the package behind a plugin, such as a database driver, has a version the plugin was tested with. Bun installs any other one without a warning. See [the versions](/guides/upgrading#versions-of-the-packages-behind-the-plugins).
- `shared-state`: rate limits, idempotency keys and the cache are shared (Redis or Memcached) or kept per instance.
- `trust-proxy` (a warning): the project has deployment files (`infra/`, `fly.toml`, `render.yaml`, ...) but neither the app nor those files set `trustProxy` / `TRUST_PROXY`, so behind a load balancer every client would share one rate-limit budget.
- `auth-url` (a warning, with `@temenosjs/better-auth`): the deployment files do not set `BETTER_AUTH_URL`, or set it to a localhost or plain `http` address. In production the session cookie would then be sent without `Secure` and the links in reset mails would point at that address.
- `providers`: the code calls `payments.*` or `subscriptions.*` and has no payments plugin (an error), calls `search.*` without Meilisearch or Typesense, or publishes realtime messages (warnings: in-memory or one instance only).
- `app` and `ready`: the app loads (so the environment is valid) and `/ready` answers 200, which checks the database and every plugin.

A failing check makes the command exit 1 with `DOCTOR_FAILED`; with `--json` the error carries every check in
`error.details.checks` (`{ id, status: 'ok' | 'warn' | 'error' | 'skipped', message }`). With a database it also reports migrations not applied yet and risky statements in them (`migrations`).

## `tmn db`

For an app with a database (`tmn new` writes `drizzle.config.ts` and `src/database/seed.ts` and adds `drizzle-kit` as a
dev dependency; `tmn add drizzle` does the same for an existing app).

| Command | Does |
|---|---|
| `tmn db generate [--name <name>] [--custom]` | Compares `src/database/schema.ts` with the migrations and writes the next SQL file into `src/database/migrations/` (`drizzle-kit generate`). It warns about statements that are risky on a live database (dropping or renaming, a new `NOT NULL` column with no default, an index built without `CONCURRENTLY`). `--custom` writes an empty file to fill in by hand. It stops with `TABLE_NOT_EXPORTED` when a module's `*.schema.ts` declares a table that `src/database/schema.ts` does not export, and prints the line to add |
| `tmn db migrate` | Applies the migrations that are not applied yet, using `MIGRATION_DATABASE_URL` when it is set and `DATABASE_URL` otherwise (from `.env` or the environment; `_FILE` works for both). It uses Drizzle's own migrator on Bun's built-in client, so no Postgres driver package is needed |
| `tmn db seed [--file <path>]` | Runs every seed exported from `src/database/seed.ts` (made with `defineSeed` from `@temenosjs/drizzle`), in the order they are written in the file. Write seeds so a second run changes nothing |
| `tmn db studio` | Opens Drizzle Studio (`drizzle-kit studio`). Studio cannot use Bun's client, so the project needs `pg` or `postgres` (`bun add -d pg`) |

Review a generated migration before you apply it, and ask before running `migrate` against a database that is not yours alone.
`tmn doctor` reports migrations that are not applied yet and risky statements in them.

**A least-privilege app user.** When the app connects as a user that does not own the tables (so
row-level security applies to it), keep the owner's URL in `MIGRATION_DATABASE_URL`: `tmn db migrate`
and doctor use it, and the app never reads it. Without it, on Postgres, doctor judges which
migrations are applied from the tables and columns they create, which the system catalog shows to
any user, and says so in the check (a migration that only adds an index or data cannot be told
applied from the catalog; doctor says that too). `tmn db migrate` as such a user stops and names
`MIGRATION_DATABASE_URL`.

Doctor loads the app and reads which plugins it really
adds with this environment, so a Redis or queue plugin added only when its variable is set counts
only when it is set.
`tmn db` expects `drizzle.config.ts` to keep `out: './src/database/migrations'`.

## `tmn better-auth admin`: the first administrator

With `@temenosjs/better-auth` in the app, `tmn better-auth admin <email>` gives a user the admin role.
With `--create` it makes the account when there is none and prints its password once; `--name` sets
the name. It is how you get into the [user dashboard](/guides/user-dashboard) the first time.

## A system of services: `tmn new system`, `tmn gen service`, `tmn dev --all`, `tmn doctor --system`, `tmn build --all`

For several services in one repository ([microservices](./microservices.md)):

```bash
tmn new system library-system            # package.json with workspaces, temenos.workspace.ts, packages/contracts
cd library-system
docker compose up -d               # Postgres (and NATS with --broker nats) for development
bun install                        # tmn comes with the system's packages
tmn gen service catalog --database postgres --auth jwt --yes
tmn gen service loans --yes        # the same questions as tmn new; the next free port
bun install
tmn dev --all                      # creates the databases and first migrations, runs every service
tmn doctor --system                # the boundaries between them
```

- `tmn new system <folder>` also writes `compose.yml` (development Postgres, and NATS with
  `--broker nats`) and a `.env` that every service shares: a random `SERVICE_SECRET` and the
  broker's address (`BROKER_DATABASE_URL`, or `NATS_URL`). `.env` is never committed;
  `.env.example` is. Postgres is published on port 5432, or on the next free port when another
  Postgres already has 5432 on this machine; `--db-port <port>` chooses it. The port is
  `POSTGRES_PORT` in `.env`, which `compose.yml` reads.
- `tmn gen service <name>` writes a whole app in `services/<name>`: package `@<system>/<name>` exporting
  its source (`"exports": { ".": "./src/app.ts" }`), `createApp({ service: { name } })`, `@elysiajs/eden`
  for `service()`, and its port as the `PORT` default. It adds the service to `temenos.workspace.ts`
  (`--port` to choose the port). It takes the flags of `tmn new` and asks the same questions. It is
  ready for messages: the system's broker plugin (`--no-broker` leaves it out), the outbox, inbox and
  saga tables in its schema, `@<system>/contracts` as a dependency, a `.env` for development, a
  `.env.test` that gives the tests a database of their own, and a test that runs on a broker in memory.
  Their database addresses use the system's Postgres port (`POSTGRES_PORT` in the system's `.env`).
  In a service without auth (`--auth none`), `tmn gen resource` makes the routes `'public'` and
  writes no test that expects a `401`.
- `tmn dev --all` (or `tmn dev loans catalog`) first gets each service's databases ready: it creates
  the missing ones on a local Postgres (the service's, its tests', the broker's) and applies its
  migrations. It never touches a database on another host. A service with no migration at all gets
  its first one written (`0000_init.sql`: its tables, the outbox, inbox and saga tables); commit it
  with the service. Every later change to the schema is yours: `tmn db generate`. `--no-setup` skips
  this. Then it runs each service with hot
  reload and gives each `PORT`, `SERVICE_NAME`, every service's address as `<NAME>_URL`, and the
  system's `.env` (`SERVICE_SECRET`, the broker's address; a secret is made for the run when there is
  none). Each line starts with the service's name; `--grep <text>` keeps only the lines with that
  text, such as one request id: a saga's steps and the commands and events they cause carry the id
  of the request that started it, so one id follows an order through every service.
- Every `tmn` command run inside a service (`tmn db migrate`, `tmn sagas list`, `tmn dlq list`,
  `tmn dev`) gets the same system settings, below the service's own `.env` and the shell. At the
  root of a system such a command says which service folder to run it in (`--cwd services/loans`).
- `tmn doctor --system` fails when a service imports another service's tables or migrations, or
  calls `service()` with a name the workspace does not have; it warns when a service imports
  another's code (other than `import type`), when an app does not name its service, or has more
  than 60 `.use()` calls on one chain; and it lists every `internal` routes module.

- `tmn build --all` (or `tmn build --all loans catalog`) runs `tmn build` in every service, one after
  another, each into its own `dist/`; `--binary` makes one executable per service.

## `tmn gen infra`

```bash
tmn gen infra --target compose     # from the system's root, or from inside any service
cp infra/.env.example infra/.env   # fill in the secrets
docker compose -f infra/compose.yml --env-file infra/.env up --build

tmn gen infra --target k8s         # Kubernetes, for a system or a single app
infra/k8s/build.sh ghcr.io/acme/library-system v42 --push
infra/k8s/deploy.sh ghcr.io/acme/library-system v42

tmn gen infra --target helm        # the same deploy as a Helm chart
infra/helm/deploy.sh ghcr.io/acme/library-system v42
```

In a system `--target` is `compose` unless you say `k8s` or `helm`; in a single app it must be
`k8s` or `helm` (the app's own `Dockerfile` already runs it with `docker run`).

With `--target compose` it reads `temenos.workspace.ts` and each service (its database, its migrations, Redis, and the
variables its env schema asks for) and writes:

| File | What it holds |
|---|---|
| `infra/compose.yml` | Each service, a `<service>-migrate` job that runs `tmn db migrate` before it starts, a health check on `/ready`, and Postgres, MySQL, MongoDB, Redis and NATS when a service uses them. Only the gateway gets a port on the host when there is one |
| `infra/service.Dockerfile`, `infra/service.Dockerfile.dockerignore` | One image recipe for every service, built from the system's root (`SERVICE_PATH` picks the service). An image holds its own service and the shared packages, not the other services; the build never reads `infra/`, `.env` files, keys, certificates or `.npmrc` |
| `infra/postgres/init.sh`, `infra/mysql/init.sh`, `infra/mongodb/init.js` | One role and one database per service (and `broker` when the broker is Postgres). A role reaches its own database only; no service gets the superuser |
| `infra/.env.example` | Every secret the services need: `SERVICE_SECRET`, one database password per service, `REDIS_PASSWORD`, `NATS_PASSWORD`; compose refuses to start while a required one is empty |

Redis and NATS ask every client for their password, and each service and migration job runs with
no Linux capability, a read-only file system (only `/tmp` can be written), and a ceiling on memory
(`SERVICE_MEMORY`, default `512m`) and processes. Base images are named by exact version.

A variable of a service whose name ends in `_URL` is kept: as a secret when it can carry a password
(`SMTP_URL`, `AMQP_URL`), as a setting when it is plainly a public address (`BETTER_AUTH_URL`, or an
`http(s)://` value in `.env.example`). Only the addresses of the system's own services
(`CATALOG_URL`) are left to the generated files.

A stack made by an earlier version connected every service as the database superuser. After
generating again, add the new passwords to `infra/.env`, then make the roles once in the running
database (the script changes nothing that is right already):

```bash
docker compose -f infra/compose.yml --env-file infra/.env up -d postgres
docker compose -f infra/compose.yml --env-file infra/.env exec postgres sh /docker-entrypoint-initdb.d/init.sh
```

Redis and NATS start asking for a password as soon as the new file is used.

Run it again after adding a service: files it wrote are written again, and a file you changed
by hand (it no longer has the `tmn gen infra` line at the top) is skipped unless you pass
`--force`.

With `--target k8s` it writes a kustomize base in `infra/k8s/base/` (per service a Deployment with
probes on `/health` and `/ready`, a Service, an autoscaler, a disruption budget and a migration
Job; an Ingress for the app or the `gateway`), the overlay `infra/k8s/production/` that is yours
(written once, never again), components for NetworkPolicies and the isolation of the namespace (both on in a new overlay) and the Prometheus operator
(`ServiceMonitor` and the alerts), the keys of each Secret in `infra/k8s/secrets/`, and `build.sh`
and `deploy.sh`. With `--target helm` it writes the same deploy as a chart in `infra/helm/<name>/`,
with `infra/helm/values.production.yaml` as yours. See [Deploy to Kubernetes](./kubernetes.md).

## `tmn extract`

Moves one module of an app into a new service of the system, for an app that grew too big:

```bash
tmn extract loans --check          # what ties loans to the rest of the app; changes nothing
tmn extract loans                  # services/loans with the module, and EXTRACTED.md
tmn extract loans --to services/lending --port 3005
```

It stops, and changes nothing, when another module imports the module's tables or files other
than its `service` and `schema`, or when the module imports another module: change those first
(call it through its service, or listen to its events). When nothing stands in the way, it makes
the service the way `tmn gen service` does, with the app's database, mounts the module there and
copies its files. The old module stays in the app until you remove it.

It never moves data. `services/<name>/EXTRACTED.md` lists the module's tables, the calls and
events in the app that must go through the new service, and the steps for moving the rows; review
it and run them yourself.

## `tmn dlq`

Messages a service gave up on (after 5 tries, or data that did not match the event) wait in the
broker's dead-letter queue ([events between services](./microservices.md#events-between-services)):

```bash
tmn dlq list                       # the newest, with service, topic, tries and reason
tmn dlq list --group notifications # only one service's
tmn dlq show 42                    # one in full: payload, request id, reason
tmn dlq retry 42                   # delivers it again to its service only
tmn dlq discard 42 --yes           # deletes it for good
```

It loads the app and uses its broker plugin, so run it in any service of the system with that
service's `.env`. The app's listeners do not run inside the command. To do the same in
the browser, add the [job dashboard](./jobs-dashboard.md).

## `tmn sagas`

The runs of the app's [sagas](./microservices.md#sagas), from its saga table:

```bash
tmn sagas list                             # the newest: status, last step, error
tmn sagas list --status failed,compensating # the ones that need a look
tmn sagas list --name borrow-book          # the runs of one saga
tmn sagas show 3f2a…                       # one run step by step: ran, retried, waited, undone
tmn sagas retry 3f2a…                      # a run stopped as failed carries on undoing
```

A run stops as `failed` only when an undo kept failing; fix the cause, then `retry` it. Everything
else carries on by itself. It loads the app and uses its database plugin; an app without a saga
table keeps its sagas in memory, where the command cannot see them.

## `tmn replay`

Rebuilds a [read model](./microservices.md#read-models) from the messages the broker keeps:

```bash
tmn replay                               # the read models of the app and the events each copies
tmn replay book-titles --yes             # empties it (its reset), then applies every kept message
tmn replay book-titles --since 2d --keep # the last two days, over what is there
```

It loads the app, reads the broker without taking messages from any service, and runs the read
model's handlers in order. Without `--keep` it asks for `--yes`, because the reset deletes the copy.

## `tmn contracts`

The events and commands that cross services live in the system's `packages/contracts`, each with
a version ([contracts and commands](./microservices.md#contracts-and-versions)).
`packages/contracts/contracts.json` records them as last accepted; commit it.

```bash
tmn contracts check                    # fails (exit 1) when a change breaks a consumer
tmn contracts update                   # records compatible changes in contracts.json
tmn contracts update --accept-breaking # records a break on purpose
tmn contracts graph                    # who publishes and who consumes each contract
tmn contracts permissions --out infra/nats/auth.conf # a NATS user per service, publishing only its own
```

A break is a removed contract, a field removed or renamed, a changed type, a field that became
required or is no longer required, a required field added, or a command that changed owner. A new
contract or a new optional field is compatible. Run `tmn contracts check` in CI (the system's
`bun run contracts`). `tmn doctor --system` runs the same comparison and also checks that each
command has exactly one `handle`, in its owner service.

## `tmn eject`

| Command | Does |
|---|---|
| `tmn eject <module> [--yes]` | Rewrites a module that uses `resource()` into the plain code it stands for: the schemas in `<name>.schema.ts` (`fromTable(...)`, one each for the row, create and update), the logic in `<name>.service.ts`, and ordinary `routes()` in `<name>.routes.ts`. Routes you wrote after `resource(...)` stay. Without `--yes` it lists the files and changes nothing; your editor or `git diff` shows the rest |
| `tmn eject templates [--force]` | Copies the generator templates to `templates/gen/` in your project. `tmn gen` uses a file from there when it exists and its own copy otherwise, so you can change one file or all of them. Delete a file to go back to the default; `--force` replaces files that are already there |

`eject <module>` reads the options of `resource()` from the source, so they must be written in place: a string, a list of strings,
`{ owner: 'column' }` or a function for `access`. Anything it cannot read (an option held in a variable, a spread) stops it with
`CANNOT_EJECT` and no file is touched. The result behaves the same: owner and role rules, hidden columns, filters, sorting, search,
soft delete, the version column and the status codes. The table must be declared in the module's own `<name>.schema.ts`, and the app
needs `src/database/db.ts`. Run your tests afterwards, and format the new code with your formatter.

Add `templates` to your formatter's ignore list: the template files hold `{{placeholders}}` and are not valid TypeScript.

## Writing a plugin: `tmn new plugin`, `tmn plugin check`

`tmn new plugin <name>` creates `temenos-plugin-<name>/`, a package ready to publish: `package.json` (keyword `temenos-plugin`,
`temenos` and `elysia` as peer dependencies, the built files in `dist/`), `src/index.ts` with the `definePlugin` call, the same
four files as a module (`src/<name>.schema.ts`, `.service.ts`, `.routes.ts`, `.test.ts`), a README and the TypeScript configs.
It has one public route, one option (`prefix`), one command and two passing tests, so there is something to run. `--install`
runs `bun install`, `--no-git` skips `git init`.

`tmn plugin check [dir]` (in the plugin's folder) says whether it is a well-formed plugin, one line per check:

- `package-json`: the keyword, `temenos` and `elysia` as peer dependencies and not as dependencies, `exports['.']` with
  `import` and `types`, `"type": "module"`, `dist` in `files`.
- `definition`: `src/index.ts` loads and exports `definePlugin(...)`; the plugin declares the `temenos` range it works with;
  command names are lower-case words joined by `-` and not repeated. Advice (a warning, not a failure): an environment variable
  named like a key, secret, token or password that is not marked `secret: true`, a command without a summary, and a
  `temenos` range that differs from the peer dependency.
- `package-name`: the package is named for the plugin (`temenos-plugin-<name>`).
- `plugin-files`: the four files exist next to `src/index.ts`.

A failing check exits 1 with `PLUGIN_CHECK_FAILED`, and `--json` lists every check in `error.details.checks`.

### Commands a plugin adds

```ts
import { definePlugin } from 'temenos'
import { defineCommand } from 'temenos/cli'

export const fines = definePlugin({
  name: 'fines',
  commands: [
    defineCommand({
      name: 'total',
      summary: 'Add up the fines of some days',
      flags: { member: { type: 'string', description: 'only this member' } },
      run(ctx) {
        ctx.print(`days: ${ctx.args[0]}`)
        return { days: Number(ctx.args[0]) }
      },
    }),
  ],
})
```

In an app that uses the plugin, `tmn fines total 5 --member m-1` runs it, and `tmn fines --help` lists the plugin's commands.
`tmn` finds them by loading the app (nothing is started, so no database is needed). The command runs in that app's process, so it
can import the app's own code. It gets the same `ctx` as built-in commands, except that it cannot ask questions (`ctx.interactive`
is always `false`: take answers from flags), and what it prints appears when it finishes. Return a value for `--json`, and throw
`new CliError('CODE', 'message')` (from `temenos/cli`) for a failure with a code of your own; any other error is `COMMAND_FAILED`.
A plugin whose name is also a built-in command (`db`, `gen`, ...) is not reachable: choose another name.

## `tmn upgrade`

| Command | Does |
|---|---|
| `tmn upgrade` | Shows the installed and wanted version of `temenos` and every `@temenosjs/*` package, the codemods that are still pending, and the steps to take. It changes nothing |
| `tmn upgrade --codemods [--yes]` | Runs the pending codemods over the project's `.ts` files and shows the diff first. Applies it with `--yes` (or when you answer yes); a codemod that fails changes no file |

A codemod is a change a release asks of your code, such as a renamed function or a moved import, written once by the
release so you need not do it by hand. Some codemods change nothing and point instead: at code a newer API does for you
(a client address read from headers, where `currentRequest()` has it) or whose behaviour a release changed (a POST that
sets `200`). `tmn upgrade` lists those places under "Worth a look", with file and line (`hints` with `--json`), while the
codemod is pending; `--codemods --yes` records it like the others. They ship in the `temenos` package (`codemods/<id>.ts`) and run in the order of the
release that introduced them. The ids of the ones already applied are in `temenos.lock.json` at the project root: commit it.
`tmn new` writes it with every codemod the release has, because a new app is already up to date; an older project without the
file counts every codemod as pending, and codemods are written to do nothing on code that is already up to date.

The usual upgrade: `bun update temenos @temenosjs/drizzle ...`, `tmn upgrade --codemods`, `tmn doctor`, `bun test`.
`tmn upgrade` makes no network request; it does not look for newer versions, so ask the package manager (`bun outdated`).

`--from <folder>` reads codemods from a folder instead of the installed package. It is how a codemod is tried before it ships:
a codemod is a file `<id>.ts` with `export default { id, since, summary, transform(file, source) }`, where `transform` returns the
new text of the file or `undefined`. A codemod that only points has `hints(file, source)` instead (or as well), which returns
`[{ line, message }]` or `undefined`.

## `tmn ai`

An AI coding agent works best when the project tells it how Temenos JS apps are built. `tmn new` installs the kit for you;
`tmn ai install` adds it to a project that has none, and `tmn ai update` brings it up to date after you upgrade `temenos`.
They are the same operation.

| File | What it is |
|---|---|
| `AGENTS.md` | The project's instructions: the fixed structure, the conventions, the commands, what to ask the user first. Filled in with your stack |
| `CLAUDE.md` | One line, `@AGENTS.md`, so Claude reads the same file |
| `.agents/skills/<name>/SKILL.md` | Step-by-step skills: `temenos-new-app`, `temenos-feature`, `temenos-plugin`, `temenos-upgrade`, `temenos-debug` |
| `.claude/skills` | A link to `.agents/skills` (a copy of each skill when `.claude/skills` is already a real folder) |

- Only the part of `AGENTS.md` between `<!-- temenos:begin ... -->` and `<!-- temenos:end -->` is Temenos JS's. Write your
  own rules above or below it: an update never touches them. If your `AGENTS.md` has no such block, one is added at the end.
- The skills are Temenos JS's too, and an update overwrites them. To change one, copy it under another name.
- A plugin can ship skills too (see the plugins guide): the ones in the plugins your project depends on (`@temenosjs/*` packages and
  packages with the `temenos-plugin` keyword) are installed with the kit and refreshed by `tmn ai update`. A skill is
  instructions your AI agent follows, so one from a package outside `@temenosjs/` is installed the first time only when you
  say yes (or pass `--yes`); until then it is listed in `skipped`. `tmn add` installs a
  new plugin's skills right after `bun install`, and `tmn remove` deletes them. Which skill came from which package is in
  `temenos.lock.json`. With `--json`, `skills` lists the plugin skills installed and `skipped` the ones left out and why.
- Creating files needs no question. An update that would change a file that already exists shows the diff and asks, or
  applies with `--yes`; with `--json` and no `--yes` it only reports (`applied: false`).
- The stack named in `AGENTS.md` is read from the project's `package.json` and `temenos.config.ts`.
- With `--json` the answer is `{ kit, created, updated, unchanged, claude, applied }`.

The agents also read `node_modules/temenos/llms.txt` and `llms-full.txt`, which ship with the package.

## `tmn mcp`

Starts a Model Context Protocol server on stdin and stdout, for AI agents that support MCP. It runs in your project folder
(or `--cwd <folder>`) and offers the commands above as tools, so an agent calls `gen_module` instead of typing a command line.

```json
{ "mcpServers": { "temenos": { "command": "bunx", "args": ["temenos", "mcp"] } } }
```

| Tool | Runs |
|---|---|
| `gen_module`, `gen_resource`, `gen_job`, `gen_event`, `gen_error`, `gen_guard` | `tmn gen ...` |
| `add_plugin`, `remove_plugin` | `tmn add`, `tmn remove`: only a preview until `apply` is `true` |
| `routes`, `graph`, `doctor`, `openapi` | the commands of the same name (read-only) |
| `client_types` | `tmn client`, for the sites already connected |
| `db_generate`, `db_migrate`, `db_seed` | `tmn db ...` |
| `run_tests` | `tmn test` |

- Each tool returns the command's own `--json` answer, as structured content and as text: `{ ok, data }`, or
  `{ ok: false, error: { code, message } }` with the call marked as an error so the agent can read it and correct itself.
- A tool takes no folder, so it cannot leave the project: a module is named by its name, a migration by a plain name, and `run_tests` takes test files below the project folder only. There is no tool for `dev`, `start`, `eject` or `new`.
- Calls run one at a time. A wrong argument is answered with what is wrong with it, not a protocol error.
- `db_migrate` changes the database named by `DATABASE_URL`: the agent is told to ask you first unless it is local, and the
  tool is marked destructive so your client can ask too.
- The server speaks MCP protocol versions `2025-11-25` down to `2024-11-05` and has no dependency.

## Flags every command has

| Flag | Does |
|---|---|
| `--json` | Prints one JSON object on stdout and nothing else there; no prompts. Progress goes to stderr. |
| `-y`, `--yes` | Takes the default for every question. |
| `--cwd <dir>` | Runs as if started in `<dir>`. |
| `-h`, `--help` | Lists the commands; after a command name, shows that command's usage and flags. |
| `-v`, `--version` | Prints the version. |

### Which code `tmn` runs

`tmn` runs code of the project it is typed in, like `bun run` does: `temenos.config.ts`, the tools it lists, and for most
commands the app itself. These rules say what counts as the project:

| What | Rule |
|---|---|
| `tmn --version`, `tmn --help`, `tmn` alone, `tmn <built-in command> --help`, `tmn new` | Read and run nothing of the folder they are typed in. The command list shows the built-in commands; `tmn <name> --help` inside a project shows a command a tool or plugin adds |
| The app's own `temenos` (a global `tmn` hands over to it) | Only `node_modules/temenos` of the project root, the folder whose `package.json` lists `temenos` (or of the workspace root above it). The package must be named `temenos` and its command file must be inside it. `TMN_NO_HANDOVER=1` keeps the copy you started |
| `temenos.config.ts` | Looked for from the current folder up to the project root (or the root of a workspace), never above it |
| Tools and plugin skills | Loaded from the project's own `node_modules` (or its workspace's), never from a folder above |
| Owner and mode (Linux, macOS) | A project folder that every user of the machine may write to, or that belongs to another user, is not used: `tmn` prints one line that says so and carries on without that project. Folders owned by root pass, and `tmn` run as root accepts any owner (a container working on a folder mounted from the host). `TMN_TRUST_DIR=<folder>` (several separated by `:`) names folders to use anyway |

`bun` itself reads `bunfig.toml` and `.env` of the current folder before any script starts, `tmn` included; that is
outside what `tmn` decides.

Prompts appear only when a person is at a terminal and has given neither `--json` nor `--yes`. A
script or an AI agent therefore never waits for input: whatever a command would ask, it also takes
as a flag.

## Colour and plain output

At a terminal `tmn` uses colour: commands in cyan, a mark before each `tmn doctor` check (`✓`, `!`,
`✗`), coloured HTTP methods in `tmn routes`, a spinner while `bun install` runs (its output is shown
only if it fails), and questions you answer with the arrow keys (or a choice's number) and Enter.
Ctrl+C at a question stops the command with `CANCELLED`.

The words are the same with and without colour. Colour is left out when:

- the output is not a terminal (a pipe, a file, most CI logs);
- `NO_COLOR` is set to anything ([no-color.org](https://no-color.org));
- `TERM=dumb`;
- `--json` is given.

`FORCE_COLOR=1` turns colour on without a terminal, and `FORCE_COLOR=0` turns it off. Without a
terminal, questions are read as lines (a number or a name, Enter for the default) and the checks
of `tmn doctor` print as `ok`, `warn`, `FAIL` and `skip`, so a script can match them.

## `--json`

```json
{ "ok": true, "data": { "...": "what the command returns" } }
{ "ok": false, "error": { "code": "NO_PROJECT", "message": "..." } }
```

Exit code: `0` done, `1` the command failed, `2` wrong usage (unknown command or flag).

## `temenos.config.ts`

The settings live in `temenos.config.ts` at the project root. `tmn` looks for it in the current
folder and the folders above it, so it works from any subfolder.

```ts include=snippets/cli/temenos.config.ts#config
```

| Setting | Default | |
|---|---|---|
| `app` | `'./src/app.ts'` | The file that exports the app. |
| `entry` | `'./src/main.ts'` | The file that starts the server (`app.listen(...)`); `tmn dev`, `build` and `start` run it. |
| `srcDir` | `'./src'` | The folder with `modules/`, `db.ts` and the rest. |
| `validation` | `'typebox'` | Which schema library generated code uses: `'typebox'` or `'zod'`. |
| `database` | `'.'` | The folder with `drizzle.config.ts`, when the schema lives in another package of a monorepo (`'../../packages/db'`). `tmn doctor` and `tmn db` read the dialect, the schema and the migrations (its `out`) there. |

Every setting is optional. A key that is not in the table is an error (so a typo is not ignored).
Paths are relative to the config file.

## Common errors

| Code | Cause | Fix |
|---|---|---|
| `NO_PROJECT` | The command needs a project and there is no `temenos.config.ts` here or above | Run it inside the project, or pass `--cwd` |
| `CLIENT_OUTDATED` | `tmn client --check`: a site's types do not match the routes | Run `tmn client` and commit the file |
| `CLIENT_TYPES` | The compiler could not read the types of the routes | The message has the compiler's lines; `bun run typecheck` shows them all |
| `NO_SITE` | The folder given to `tmn client` has no `package.json` | Create the site with its own command first |
| `CONFIG_INVALID` | The config has an unknown key, a wrong value, or does not load | The message names the file and the setting |
| `APP_FAILED` | `routes`, `openapi` or `doctor` could not load the app | The message is the app's own error, often a missing environment value |
| `NO_APP` | The app file is missing or does not export `app` | Fix the file or the `app` setting |
| `DOCTOR_FAILED` | A `tmn doctor` check failed | Read the lines marked `FAIL` |
| `NO_DB_CONFIG` | `tmn db` in a project without `drizzle.config.ts` | `tmn add drizzle` |
| `NO_DRIZZLE_KIT` / `MISSING_DRIVER` | drizzle-kit, or the Postgres driver Studio needs, is not installed | `bun add -d drizzle-kit` / `bun add -d pg` |
| `NO_DATABASE_URL` | `migrate` found no `DATABASE_URL` | Set it in `.env` |
| `SEED_FAILED` | A seed threw; the message names it and `error.details.ran` lists the seeds that finished | Fix the seed |
| `NOT_A_RESOURCE` / `CANNOT_EJECT` | `tmn eject` found no `resource()` in the module, or an option it cannot read | The message names the file and the option |
| `PLUGIN_CHECK_FAILED` | A `tmn plugin check` check failed | Read the lines marked `FAIL` |
| `CODEMOD_FAILED` / `CODEMOD_INVALID` / `LOCK_INVALID` | A codemod threw (the message names it and the file) or has the wrong shape, or `temenos.lock.json` is not `{ "codemods": [...] }` | Nothing was changed; fix and run again |
| `USAGE` (exit 2) | Unknown command or flag | `tmn --help` |
