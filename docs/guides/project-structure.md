# Project structure

Every Temenos JS app has the same folders, and every feature is a module with the same four files. A new person, or an AI agent, knows where things are before opening anything.

## The folders

```
library-api/
├── src/
│   ├── main.ts            starts the server (the only file that calls listen)
│   ├── app.ts             createApp(), plugins first, then your modules
│   ├── config/env.ts      the settings the app reads, checked at startup
│   ├── auth/              who a user is (depends on the auth you chose)
│   ├── database/          the client, schema.ts, migrations/ (when you chose a database)
│   ├── common/guards/     checks shared by several modules (tmn gen guard)
│   └── modules/
│       └── books/         one folder per feature
├── test/app.test.ts       boots the app and checks /health
├── temenos.config.ts      settings for the tmn command
├── .env.example           the variables to copy to .env
├── Dockerfile             the production image (.dockerignore next to it)
├── AGENTS.md, CLAUDE.md   instructions for coding agents (the AI kit)
└── package.json
```

Only what you chose is written: an app with `--database none` has no `database/` folder and no database plugin.

## A module is four files

```
src/modules/books/
├── books.schema.ts     what the data looks like: request, response and event shapes
├── books.service.ts    the logic; plain functions, nothing about HTTP
├── books.routes.ts     the URLs; reads the request, calls the service, returns the result
└── books.test.ts       tests for the module
```

All four exist even in a small module. Nothing is a single-file module, so you never have to decide where a new piece goes.

| File | Holds | Must not hold |
|---|---|---|
| `*.schema.ts` | `t.Object(...)` shapes, `event()` definitions | logic |
| `*.service.ts` | business rules, queries, `job()` definitions | `Request`, `Response`, status codes |
| `*.routes.ts` | `routes('/books')` with its handlers and route options | rules that another module might need |
| `*.test.ts` | tests that use `temenos/testing` | |

`tmn gen module books` writes the four files and adds `.use(booksRoutes)` to `src/app.ts`. [Your first API](/guides/tutorial) builds one by hand.

## How modules connect

- A module is added to the app with `.use(booksRoutes)` in `src/app.ts`.
- A module calls another module's **service**, never its routes.
- Plugins (database, auth, mail) go first in `src/app.ts`, so every module can use them.
- Services are plain objects you import. There is no container and no decorators; see [Services](/guides/services).

## Related

- [Your first API](/guides/tutorial)
- [Routes](/guides/routes) and [Services](/guides/services)
- [The `tmn gen` command](/guides/cli)
