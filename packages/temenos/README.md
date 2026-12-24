<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/temenosjs/temenos/main/docs/public/logo-dark.svg">
    <img alt="Temenos JS" src="https://raw.githubusercontent.com/temenosjs/temenos/main/docs/public/logo.svg" width="88" height="88">
  </picture>
</p>

<h1 align="center">Temenos JS</h1>

<p align="center">
  <strong>Write the rule. The rest is decided.</strong><br>
  An opinionated backend framework for Bun, built on Elysia, with a fixed module structure.
</p>

<p align="center">
  <a href="https://temenosjs.github.io/temenos/"><strong>Documentation</strong></a> ·
  <a href="https://temenosjs.github.io/temenos/guides/installation">Get started</a> ·
  <a href="https://temenosjs.github.io/temenos/reference/">Reference</a> ·
  <a href="https://temenosjs.github.io/temenos/reference/plugins">Plugins</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/temenos"><img alt="npm" src="https://img.shields.io/npm/v/temenos?color=2952f5&label=npm"></a>
  <a href="https://github.com/temenosjs/temenos/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/temenosjs/temenos/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/temenosjs/temenos/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2952f5"></a>
  <img alt="Bun 1.2 or newer" src="https://img.shields.io/badge/bun-%E2%89%A51.2-0a0c10?logo=bun">
</p>

---

Login, roles, validation, typed errors, background jobs and an AI kit are already in place, so the
code you write is the code only you can write. Every module is the same four files in every app,
so people and coding agents find things where they expect them.

## Quick start

You need [Bun](https://bun.sh) 1.2 or newer. The npm package is `temenos`; the plugins are `@temenosjs/*`.

```bash
bun add -g temenos                  # once: installs the tmn command
tmn new library-api --database none --auth none --queue none --yes --install
cd library-api
cp .env.example .env
tmn dev
```

Open `http://localhost:3000/health` and you get `{ "status": "ok" }`. The API reference is served
at `http://localhost:3000/docs` in development.

### With Postgres and a login

Without those flags, `tmn new` asks for a database, authentication, background jobs, a cache, email and a schema
library. With `--yes` it takes the defaults: Postgres, Better Auth and pg-boss.

```bash
tmn new library-app --yes --install
cd library-app
cp .env.example .env       # then set BETTER_AUTH_SECRET: openssl rand -base64 32
docker run -d --name library-app-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_app postgres:17

tmn gen resource books     # a table, CRUD routes with roles, and a test
tmn db generate            # the migration for the login tables and the books
tmn db migrate
tmn dev
```

Two more commands you will use soon:

```bash
tmn add resend             # a provider: the package, the .use() and the env variables
tmn doctor                 # checks the structure, the versions and the app
```

To try it without installing anything, run `bunx temenos new library-api`. [The `tmn` command line](https://temenosjs.github.io/temenos/guides/cli) has every command.

## One module, four files

```ts
// src/modules/books/books.routes.ts
export const booksRoutes = routes('/books', { tag: 'Books' })
  .get('/', () => booksService.list(), { public: true, response: t.Array(Book) })
  .post('/', ({ body }) => booksService.add(body), {
    role: 'admin',
    body: NewBook,
    response: Book,
  })
  .post('/:id/borrow', ({ params }) => booksService.borrow(params.id), {
    params: t.Object({ id: t.Numeric() }),
    response: Book,
  })
```

```ts
// src/modules/books/books.service.ts: the rule, with no HTTP in it
borrow(id: number): BookRow {
  const book = rows.get(id)
  if (!book) throw new NotFoundException(`Book ${id} not found`)
  if (!book.available) throw new ConflictException('This book is already on loan')
  book.available = false
  return book
}
```

Next to them sit `books.schema.ts` (what a book looks like) and `books.test.ts`. Rate limits,
login, the `admin` role and body validation run before your rule. A second member who tries to
borrow the same book gets a typed answer:

```json
{ "statusCode": 409, "error": "Conflict", "message": "This book is already on loan", "code": "CONFLICT" }
```

[Your first API](https://temenosjs.github.io/temenos/guides/tutorial) builds this module step by step in about half an hour.

## What you get

| | |
|---|---|
| **Four files per module** | `routes · service · schema · test`, the same in every app. |
| **Typed errors** | Every error has a stable code and a typed response, so clients branch on the code. |
| **Safe by default** | Security headers, CSRF checks, rate limits and request size limits are on until you turn them off. |
| **Background work that survives** | Events leave through an outbox after the transaction commits. Jobs retry. Cron runs once across instances. |
| **Tests that need no setup** | `testApp(app)` logs in as anyone with one call, uses fakes for mail, storage and queues, and rolls the database back after each test. |
| **Built for AI agents** | Every app comes with an `AGENTS.md`, skills, `llms.txt` and an MCP server (`tmn mcp`). |
| **Providers, not lock-in** | Your modules talk to a contract. Changing the service behind it changes one line. |

## Official plugins

Add one with `tmn add <name>`, for example `tmn add drizzle`. Each plugin provides
one contract, so you can swap it for another provider of the same contract.

| Contract | Plugins |
|---|---|
| Data | `@temenosjs/drizzle`, `@temenosjs/prisma`, `@temenosjs/kysely`, `@temenosjs/typeorm`, `@temenosjs/mikro-orm`, `@temenosjs/sequelize`, `@temenosjs/mongodb`, `@temenosjs/mongoose`, `@temenosjs/dynamodb` |
| Auth | `@temenosjs/better-auth`, `@temenosjs/api-keys`, `@temenosjs/oauth`, `@temenosjs/jwt` |
| Queue | `@temenosjs/pg-boss`, `@temenosjs/bullmq`, `@temenosjs/sqs`, `@temenosjs/rabbitmq` |
| Broker (events between services) | `@temenosjs/nats`, `@temenosjs/broker-postgres` |
| Gateway (one entry point for a system) | `@temenosjs/gateway` |
| Cache | `@temenosjs/cloudflare-kv`, `@temenosjs/memcached`, `@temenosjs/redis` |
| Mail | `@temenosjs/resend`, `@temenosjs/sendgrid`, `@temenosjs/ses`, `@temenosjs/postmark`, `@temenosjs/mailgun`, `@temenosjs/brevo`, `@temenosjs/smtp` |
| SMS | `@temenosjs/twilio`, `@temenosjs/msg91` |
| Push notifications | `@temenosjs/web-push`, `@temenosjs/fcm` |
| Storage | `@temenosjs/s3`, `@temenosjs/gcs`, `@temenosjs/azure-blob` |
| Search | `@temenosjs/meilisearch`, `@temenosjs/typesense` |
| Payments | `@temenosjs/stripe`, `@temenosjs/razorpay`, `@temenosjs/paypal`, `@temenosjs/paddle`, `@temenosjs/mollie`, `@temenosjs/cashfree`, `@temenosjs/paystack` |
| Outgoing webhooks | `@temenosjs/webhooks` |
| AI models | `@temenosjs/anthropic`, `@temenosjs/openai` |
| Feature flags | `@temenosjs/posthog`, `@temenosjs/launchdarkly` |
| Tracing | `@temenosjs/opentelemetry` |
| Errors | `@temenosjs/sentry` |
| Server timing | `@temenosjs/server-timing` |
| Job dashboard | `@temenosjs/jobs-dashboard` |

## Documentation

Read the docs at **[temenosjs.github.io/temenos](https://temenosjs.github.io/temenos/)**. Their source lives in [`docs/`](https://github.com/temenosjs/temenos/blob/main/docs) and builds locally with `bun run docs:dev`.

- Get started: [Installation](https://temenosjs.github.io/temenos/guides/installation) · [Your first API](https://temenosjs.github.io/temenos/guides/tutorial) · [Project structure](https://temenosjs.github.io/temenos/guides/project-structure) · [Build with AI](https://temenosjs.github.io/temenos/guides/build-with-ai)
- Core: [Routes](https://temenosjs.github.io/temenos/guides/routes) · [Validation](https://temenosjs.github.io/temenos/guides/validation) · [Errors](https://temenosjs.github.io/temenos/guides/errors) · [Database](https://temenosjs.github.io/temenos/guides/database) · [Auth](https://temenosjs.github.io/temenos/guides/auth) · [Events](https://temenosjs.github.io/temenos/guides/events) · [Jobs](https://temenosjs.github.io/temenos/guides/jobs) · [Testing](https://temenosjs.github.io/temenos/guides/testing)
- Production: [Security](https://temenosjs.github.io/temenos/guides/security) · [Deployment](https://temenosjs.github.io/temenos/guides/deployment) · [Environment variables](https://temenosjs.github.io/temenos/guides/environment-variables) · [Upgrading](https://temenosjs.github.io/temenos/guides/upgrading)
- Why it works this way: [Philosophy](https://temenosjs.github.io/temenos/guides/philosophy) · [Elysia underneath](https://temenosjs.github.io/temenos/guides/elysia-underneath)

## Repository

| Path | What is there |
|---|---|
| `packages/temenos` | The framework and the `tmn` CLI, published as [`temenos`](https://www.npmjs.com/package/temenos) |
| `plugins/*` | The official plugins, published as `@temenosjs/*` |
| `docs` | The documentation site and its tested code samples |
| `design` | The design, decisions (ADRs) and progress |

```bash
bun install
docker compose up -d    # Postgres and Redis for the end-to-end tests
bun run typecheck && bun run lint && bun test
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](https://github.com/temenosjs/temenos/blob/main/CONTRIBUTING.md) for how changes land, the checks
to run and the project rules. To report a vulnerability, see [SECURITY.md](https://github.com/temenosjs/temenos/blob/main/SECURITY.md).

## License

[MIT](https://github.com/temenosjs/temenos/blob/main/LICENSE)
