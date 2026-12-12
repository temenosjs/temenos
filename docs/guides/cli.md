# The `tmn` command line

`tmn` (also installed as `temenos`) is the command line of a Temenos project. It is installed with
the `temenos` package: `bunx tmn --help`, or `bun run tmn` once it is in your scripts.

```
tmn <command> [arguments] [flags]
```

Commands arrive task by task (`new`, `gen`, `add`, `dev`, `routes`, `doctor`, ...); `tmn --help`
lists the ones your version has.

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
