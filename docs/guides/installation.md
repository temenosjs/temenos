# Install the `tmn` command and create an app

Temenos JS comes with a command line, `tmn`. Install it once, and it creates your app, writes your modules, adds plugins and runs the server. This page takes you from nothing to a server that answers `/health`.

## 1. Install the command

You need **Bun 1.2 or newer** ([bun.sh](https://bun.sh); check with `bun --version`). Then:

```bash
bun add -g temenos
tmn --version
```

The npm package is `temenos` and the command it installs is `tmn`. The official plugins are `@temenosjs/*`; `tmn add` installs them for you.

Do not want to install it? [Run it without installing](#without-installing) works too.

## 2. Create the app

Start with an app that needs nothing else on your machine: no database and no login yet.

```bash
tmn new library-api --database none --auth none --queue none --yes --install
```

Without the flags, `tmn new library-api --install` asks six questions: database, authentication, background jobs, cache, email and schema library. `--install` runs `bun install` when it is done, and `--yes` takes the default for every question you did not answer.

The folder name is the app name: lower-case letters, digits and `-`. A folder that already has files in it is refused. [Choose your setup](/guides/setup) builds this line for you.

## 3. Start it

```bash
cd library-api
cp .env.example .env
tmn dev
```

`tmn dev` restarts the server when a file changes.

Open `http://localhost:3000/health`:

```json
{ "status": "ok" }
```

The API reference is at `http://localhost:3000/docs` in development. It is off in production unless you turn it on (see [Create your app](/guides/create-app)).

## 4. Add your first feature

Let `tmn` write the files. It puts them where the structure expects them, mounts the module in
`src/app.ts` and adds a test:

```bash
tmn gen module books
```

Open `http://localhost:3000/docs` again: the books route is there. It answers `401` until you add a login or
write `public: true`, because every route is closed by default. [Your first API](/guides/tutorial) goes on from here.

## With Postgres and a login

The defaults of `tmn new` are Postgres, sign-up and login with Better Auth, and background jobs kept in Postgres. That app
needs a running Postgres and one secret before it starts:

```bash
tmn new library-app --yes --install
cd library-app
cp .env.example .env
```

1. Put a value in `BETTER_AUTH_SECRET` in `.env`. `openssl rand -base64 32` makes one.
2. Start Postgres. With Docker, this line matches the `DATABASE_URL` in `.env`. To use a Postgres you already have, create a
   database and change `DATABASE_URL`.

```bash
docker run -d --name library-app-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_app postgres:17
```

3. Create the tables and start the app:

```bash
tmn gen resource books     # a books table with list, view, create, update and delete routes
tmn db generate            # the migration, for the login tables and the books
tmn db migrate             # applied to DATABASE_URL
tmn dev
```

Without a value that the app needs, startup stops with a message that names the variable; it never starts half configured.

## The commands you will use most

| I want to | Run |
|---|---|
| Add a table with its CRUD routes and a test | `tmn gen resource books` |
| Add a module for my own rules | `tmn gen module loans` |
| Add a provider: mail, cache, payments, storage | `tmn add resend` |
| Run the app while I work | `tmn dev` |
| Run the tests | `tmn test` |
| See every route and who may call it | `tmn routes` |
| Find problems, with how to fix them | `tmn doctor` |

`tmn --help` lists every command, and `tmn <command> --help` prints its flags and examples. [The `tmn` command line](/guides/cli) explains them all.

## Keep the command up to date

```bash
bun add -g temenos@latest
```

Every app has its own copy of `temenos` in `package.json`. Inside an app, `tmn` runs that copy, so apps on different versions work side by side and what it writes always fits the app. The version you installed is used for `tmn new`, and outside a project. `tmn --version` says which one answers.

The installed `tmn` must be 1.16 or later for this. An older one runs its own version everywhere, so keep it and your app on the same version.

In CI and in scripts you share, write `bunx temenos <command>`: it needs no global install.

## Without installing

`bunx` runs the command without a global install. Inside a project it uses the app's own copy:

```bash
bunx temenos new library-api
cd library-api
bun install
bunx temenos gen module books
```

Every `tmn` command in these docs works this way: write `bunx temenos` in place of `tmn`. `temenos` is the name of the package and a second name of the command, so the same line works inside a project and outside one.

## What next

- [Your first API](/guides/tutorial) builds a small library API in about half an hour.
- [The `tmn` command line](/guides/cli) shows a typical session and every command.
- [What are you building?](/guides/start) gives you a path for your kind of app.
- [Project structure](/guides/project-structure) explains the folders `tmn new` made.
- [Build with AI](/guides/build-with-ai) shows how the files for coding agents work.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `bun: command not found` | Bun is not installed | Install it from bun.sh, then open a new terminal |
| `tmn: command not found` | The command is not installed, or Bun's folder for commands is not on your `PATH` | Run `bun add -g temenos`. If it warns about `$PATH`, add the folder that `bun pm bin -g` prints to your `PATH` and open a new terminal |
| A variable name and "is required" at startup | `.env` is missing a value | Copy `.env.example` to `.env` and fill it in |
| `connect ECONNREFUSED 127.0.0.1:5432` | Postgres is not running | Start it ([With Postgres and a login](#with-postgres-and-a-login)) or point `DATABASE_URL` at yours |
| `database "library_app" does not exist` | Postgres runs, but has no database with that name | Create it, or change the name at the end of `DATABASE_URL` |
| `relation "user" does not exist`, or sign-up answers `500` | The tables are not there yet | Run `tmn db generate`, then `tmn db migrate` |
| The folder is refused | It already has files in it | Choose a new folder name |

## Related

- [The `tmn` command line](/guides/cli)
- [Choose your setup](/guides/setup)
- [Environment variables](/guides/environment-variables)
