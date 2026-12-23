# Install Temenos JS and create an app

You need Bun, and one command creates a working app. This page takes you from nothing to a server that answers `/health`.

## Requirements

- **Bun 1.2 or newer.** Temenos JS runs on Bun only. Check with `bun --version`.
- **Docker** (optional): the examples that use Postgres or Redis start them with `docker compose up -d`.

## Create the app

```bash
bunx temenos new library-api
```

The npm package of Temenos JS is `temenos`, its official plugins are `@temenosjs/*`, and its command is `tmn`.

On a terminal, `tmn new` asks six questions: database, authentication, background jobs, cache, email and schema library. Add `--yes` to take every default, or pass flags to answer them up front:

```bash
bunx temenos new library-api --database postgres --auth jwt --queue none --yes
```

The folder name is the app name: lower-case letters, digits and `-`. A folder that already has files in it is refused. [The CLI guide](/guides/cli) lists every choice and flag.

## Start it

```bash
cd library-api
bun install
cp .env.example .env     # then fill in the values the file lists
bun run dev
```

`bun run dev` runs `tmn dev`, which restarts the server when a file changes. Without a value that the app needs, startup stops with a message that names the variable; it never starts half configured.

Open `http://localhost:3000/health`:

```json
{ "status": "ok" }
```

The API reference is at `http://localhost:3000/docs` in development. It is off in production unless you turn it on (see [Create your app](/guides/create-app)).

## Add your first feature

Let `tmn` write the files. It puts them where the structure expects them, mounts the module in
`src/app.ts` and adds a test:

```bash
bunx tmn gen resource books     # a books table with list, view, create, update and delete routes
bunx tmn db generate            # the migration for the new table
bunx tmn db migrate             # applied to DATABASE_URL
```

Open `http://localhost:3000/docs` again: the books routes are there. Without a database, use
`bunx tmn gen module books` for the four empty files. [The CLI guide](/guides/cli) shows everything else
`tmn` does.

## Check the project

```bash
bun run test            # the test that boots the app and checks /health
bun run typecheck
bunx tmn doctor         # looks for setup problems and says how to fix them
```

## What next

- [Your first API](/guides/tutorial) builds a small library API in about half an hour.
- [The `tmn` command line](/guides/cli) generates modules, adds plugins and checks the project.
- [Project structure](/guides/project-structure) explains the folders `tmn new` made.
- [Build with AI](/guides/build-with-ai) shows how the files for coding agents work.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `bun: command not found` | Bun is not installed | Install it from bun.sh, then open a new terminal |
| A variable name and "is required" at startup | `.env` is missing a value | Copy `.env.example` to `.env` and fill it in |
| The folder is refused | It already has files in it | Choose a new folder name |

## Related

- [The `tmn` command line](/guides/cli)
- [Create your app](/guides/create-app)
- [Environment variables](/guides/environment-variables)
