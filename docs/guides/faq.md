# Frequently asked questions

Short answers to what people ask first: speed, Node, Elysia, schemas, databases and AI agents, with a link to the page that explains each.

## Is it fast?

For most apps, yes: a request usually waits milliseconds for a database or another service, and Temenos JS adds a small part of one. With a login, a Redis rate limit, metrics and logs on, one core of a 2.1 GHz cloud machine takes about 8,400 requests per second that read a row from Postgres. Plain Bun and plain Elysia are faster, because they do less: the same row takes plain Elysia with those features written by hand 88 microseconds of processor time, and Temenos JS 119. [Benchmarks](/guides/benchmarks) has all the numbers, why they come out that way, and how to run them yourself.

## Does it run on Node?

No. Temenos JS runs on Bun (1.2 or newer). Node support is out of scope until people ask for it.

## Why no dependency injection?

A service is a plain object and a dependency is an `import`. Your editor can follow an import, a test can replace one with `spyOn`, and nothing has to be registered. What a container normally carries (the current user, the transaction, the request id) travels in the request context instead ([Transactions and context](/guides/concepts-context)).

## Can I use any Elysia plugin?

Yes. `createApp()` and `routes()` return Elysia instances, so `.use()` takes any Elysia plugin ([Elysia underneath](/guides/elysia-underneath)).

## What happens when Elysia upgrades?

Only `packages/temenos/src/elysia/` touches Elysia's hooks, macros and type internals, so an Elysia upgrade should change that folder and not the framework. Temenos JS names the Elysia range it supports, and `tmn doctor` reports a version outside it.

## TypeBox or Zod?

TypeBox (`t`) is the default: it is Elysia's own schema library, so its types, validation and API reference need no adapter. Zod works through Standard Schema, and `tmn new --validation zod` sets an app up for it.

## Do I have to use Drizzle?

No. The database is a contract (`Database`): Drizzle (Postgres, MySQL, SQLite), Prisma, Kysely, TypeORM, MikroORM, Sequelize, MongoDB, Mongoose and DynamoDB have plugins. `resource()` and the column helpers work with Drizzle; the others give you transactions, error mapping and the outbox, and you write the queries ([Database](/guides/database)).

## Can I use it without a database?

Yes: `tmn new --database none`. Jobs then run in memory, and the outbox, `resource()` and Better Auth need a database.

## Why is every route closed by default?

So forgetting a guard cannot expose a route. You write `public: true` to open one, and `tmn routes` lists who can call each route ([Authorization](/guides/authorization)).

## Why four files per module, even for a small one?

So there is one shape everywhere: you, a teammate and an AI agent know where a rule, a schema or a URL lives without looking. `tmn doctor` checks it ([Project structure](/guides/project-structure)).

## Does it work with my AI coding agent?

`tmn new` writes `AGENTS.md`, which many agents read, and `CLAUDE.md` for Claude Code, plus skills and `llms.txt` ([Build with AI](/guides/build-with-ai)). `tmn mcp` gives agents that support MCP the commands as tools.

## Where do I report a problem or ask for a feature?

On the project's GitHub repository: the icon in the page header links to it.

## Related

- [Philosophy](/guides/philosophy)
- [Your first API](/guides/tutorial)
