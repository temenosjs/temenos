# Environment variables

Declare every variable your app needs once, in one file. Temenos JS checks them when the app starts,
so a missing or malformed value stops the start with a clear list instead of failing later in a
request.

## Quick start

```ts include=snippets/env/env.ts#env
```

Import `env` anywhere and read typed values: `env.PORT` is a `number`, `env.CORS_ORIGINS` is a
`string[]`. Bun loads your `.env` file into the environment for you.

If something is wrong, the app prints every problem at once and exits with code 1:

```text
Invalid environment variables:
  - DATABASE_URL is required
  - PORT is invalid: Expected union value (got 'abc')
Fix them in your .env file or the environment, then start again.
```

## Rules

- Values start as text. `t.Numeric()` (or `t.Number()`) reads a number, `t.BooleanString()` (or
  `t.Boolean()`) reads `true`/`false`/`1`/`0`, and `t.CommaList(...)` reads a list (`'a, b,,c'` becomes
  `['a', 'b', 'c']`).
- An empty variable (`PORT=`) counts as not set.
- A `default` in the schema is used when the variable is not set. `t.Optional(...)` makes a
  variable optional (`undefined` when not set).
- Variables you do not declare are ignored and are not on `env`.
- `secret: true` values are never printed (errors say `value hidden`) and do not show up in
  `Object.keys(env)`, `JSON.stringify(env)` or `console.log(env)`. Read them directly:
  `env.BETTER_AUTH_SECRET`.

## Secrets in files

Docker and Kubernetes mount secrets as files. Point at the file with the variable's name plus `_FILE`
and leave the variable itself unset:

```bash
AUTH_SECRET_FILE=/run/secrets/auth_secret     # env.AUTH_SECRET is the file's content
```

- Works for every declared variable, a plugin's included. One trailing newline is dropped.
- A value read from a file is treated as a secret: logs and error messages never show it.
- Setting both `X` and `X_FILE`, a file that cannot be read, and an empty file are problems, reported
  like any other.
- The variables Temenos JS reads itself work the same way when `createApp()` runs:
  `SERVICE_SECRET_FILE`, `STORAGE_SECRET_FILE`, `ENCRYPTION_KEY_FILE`, `METRICS_TOKEN_FILE`, `HEAP_TOKEN_FILE` and
  `DATABASE_URL_FILE`.
- `MIGRATION_DATABASE_URL` (or `MIGRATION_DATABASE_URL_FILE`) is read only by `tmn db migrate` and
  `tmn doctor`, never by the app: the URL of the user that owns the tables, when the app connects as
  a user with fewer rights. See [the `tmn db` commands](/guides/cli).

- `TRUST_PROXY` (`true`, `false` or a number) sets `createApp({ security: { trustProxy } })` when
  the app does not: how many proxies sit in front, so the client address and the rate limit come
  through them. See [rate limiting](/guides/rate-limiting).

## Defaults

| Behavior | Default | How to change |
|---|---|---|
| Where values come from | the real environment | pass `{ source }` as the second argument (tests, tools) |
| On a problem | print the list and exit with code 1 | with `{ source }`, a `TemenosConfigError` is thrown instead |

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `X is required` | Not set, or set to an empty string, and no default | Set it in `.env` or the environment, or add a `default` |
| `X is invalid: ... (got '...')` | The value does not match its schema | Fix the value; for numbers and lists check you used `t.Numeric()` / `t.CommaList()` |
| `X is invalid (value hidden)` | A `secret` value (or one read from a file) does not match its schema | Check the value; it is never printed |
| `X and X_FILE are both set: keep one` | The value is given twice | Remove one of them |
| `X_FILE points at ..., which cannot be read (ENOENT)` | The file is not mounted, or the path is wrong | Check the secret is mounted into the container at that path |

## Related

- Create your app
- Plugins declare their own variables, checked the same way
- See and change them while you develop: [the env editor](/guides/devtools)
