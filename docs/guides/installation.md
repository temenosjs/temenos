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

```bash
tmn new library-api --install
```

`tmn new` asks six questions: database, authentication, background jobs, cache, email and schema library. `--install` runs `bun install` when it is done. Add `--yes` to take every default, or pass flags to answer them up front:

```bash
tmn new library-api --database postgres --auth jwt --queue none --yes --install
```

The folder name is the app name: lower-case letters, digits and `-`. A folder that already has files in it is refused. [Choose your setup](/guides/setup) builds this line for you.

## 3. Start it

```bash
cd library-api
cp .env.example .env     # then fill in the values the file lists
tmn dev
```

`tmn dev` restarts the server when a file changes. Without a value that the app needs, startup stops with a message that names the variable; it never starts half configured.

Open `http://localhost:3000/health`:

```json
{ "status": "ok" }
```

The API reference is at `http://localhost:3000/docs` in development. It is off in production unless you turn it on (see [Create your app](/guides/create-app)).

## 4. Add your first feature

Let `tmn` write the files. It puts them where the structure expects them, mounts the module in
`src/app.ts` and adds a test:

```bash
tmn gen resource books     # a books table with list, view, create, update and delete routes
tmn db generate            # the migration for the new table
tmn db migrate             # applied to DATABASE_URL
```

Open `http://localhost:3000/docs` again: the books routes are there. The database must be running; without one, use
`tmn gen module books` for the four files with no table.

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
| The folder is refused | It already has files in it | Choose a new folder name |

## Related

- [The `tmn` command line](/guides/cli)
- [Choose your setup](/guides/setup)
- [Environment variables](/guides/environment-variables)
