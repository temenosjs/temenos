# The `tmn` command line

`tmn` (also installed as `temenos`) is the command line of a Temenos project. It is installed with
the `temenos` package: `bunx tmn --help`, or `bun run tmn` once it is in your scripts.

```
tmn <command> [arguments] [flags]
```

Commands arrive task by task (`new`, `gen`, `add`, `dev`, `routes`, `doctor`, ...); `tmn --help`
lists the ones your version has.

## `tmn new <folder>`

Creates an app: the fixed layout, the plugins you choose wired into `src/app.ts`, an env schema, a
`.env.example`, and a test that boots the app and checks `/health`.

```bash
bunx tmn new library-api            # asks, on a terminal
bunx tmn new library-api --yes      # takes every default, no questions
bunx tmn new library-api --database postgres --auth jwt --queue none --mail resend --json
```

| Question | Flag | Choices (default first) |
|---|---|---|
| Database | `--database` | `postgres` (Drizzle), `none` |
| Authentication | `--auth` | `better-auth`, `jwt`, `none` |
| Background jobs | `--queue` | `pg-boss`, `bullmq`, `none` |
| Cache | `--cache` | `none`, `redis` |
| Email | `--mail` | `none`, `resend` |
| Schema library | `--validation` | `typebox`, `zod` |
| API reference at `/docs` | `--docs` / `--no-docs` | on |

- `better-auth` and `pg-boss` need a database; they are not offered without one, and asking for them with
  `--database none` is an error. Choosing `--database none` makes the defaults for both `none`.
- Only what you choose is written: no unused plugin, env variable or file.
- The folder name is the app name (lower-case letters, digits, `-`). A folder that has files in it is refused.
- `git init` runs unless you pass `--no-git` (or the folder is already inside a repository).
  `bun install` runs only with `--install`.
- With `--json` the answer is `{ name, dir, answers, files, git, installed, nextSteps }`.

The generated `src/modules/` is empty: add the first feature with the generator (a later command). The
files come from templates that ship in the package (`templates/new`); `tmn eject templates` will copy
them out so you can change them.

For a Better Auth app the tables are in `src/auth/schema.ts`; creating them in the database comes with the
`tmn db` commands.

## `tmn gen`

Adds to an existing app, in the places the module rules put things. Run it inside the project.

| Command | Does |
|---|---|
| `tmn gen module <name>` | The four files in `src/modules/<name>/` and `.use(<name>Routes)` in `src/app.ts` |
| `tmn gen resource <name>` | The same four files with a Drizzle table and a `resource()` (needs a database); the table is exported from `src/database/schema.ts` |
| `tmn gen job <name> --module <m>` | A `job()` at the end of the module's service file, `.use()`d by the module's routes |
| `tmn gen event <name> --module <m>` | An `event()` in the module's schema file (`loan.created` → `LoanCreated`) |
| `tmn gen error <CODE> --module <m> [--status 409] [--message "..."]` | An entry in the module's `errors({ ... })`, created the first time |
| `tmn gen guard <name>` | `src/common/guards/<name>.ts`: a function that throws when a request must not go on, used as `beforeHandle`, with a test |

The edits to existing files are made on the syntax tree, not by searching text: `src/app.ts` must still be
`export const app = createApp(...)` followed by `.use(...)` calls. When a file is not in a shape that can be
edited safely, `tmn gen` writes nothing and tells you the exact line to add by hand (`CANNOT_EDIT`). A file or
entry that already exists is `EXISTS`, never overwritten. Names are used as given: `loans` gives `loansRoutes`
and the prefix `/loans`.

With `--json` the answer is `{ kind, name, created, changed, notes }`.

The templates behind the generators are in `templates/gen/` in the package.

## Flags every command has

| Flag | Does |
|---|---|
| `--json` | Prints one JSON object on stdout and nothing else there; no prompts. Progress goes to stderr. |
| `-y`, `--yes` | Takes the default for every question. |
| `--cwd <dir>` | Runs as if started in `<dir>`. |
| `-h`, `--help` | Lists the commands; after a command name, shows that command's usage and flags. |
| `-v`, `--version` | Prints the version. |

Prompts appear only when a person is at a terminal and has given neither `--json` nor `--yes`. A
script or an AI agent therefore never waits for input: whatever a command would ask, it also takes
as a flag.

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
| `srcDir` | `'./src'` | The folder with `modules/`, `db.ts` and the rest. |
| `validation` | `'typebox'` | Which schema library generated code uses: `'typebox'` or `'zod'`. |

Every setting is optional. A key that is not in the table is an error (so a typo is not ignored).
Paths are relative to the config file.

## Common errors

| Code | Cause | Fix |
|---|---|---|
| `NO_PROJECT` | The command needs a project and there is no `temenos.config.ts` here or above | Run it inside the project, or pass `--cwd` |
| `CONFIG_INVALID` | The config has an unknown key, a wrong value, or does not load | The message names the file and the setting |
| `USAGE` (exit 2) | Unknown command or flag | `tmn --help` |
