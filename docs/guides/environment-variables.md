# Environment variables

Declare every variable your app needs once, in one file. Temenos checks them when the app starts,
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

- Values start as text. Use `t.Numeric()` for numbers, `t.BooleanString()` for true/false and
  `t.CommaList(...)` for lists (`'a, b,,c'` becomes `['a', 'b', 'c']`).
- An empty variable (`PORT=`) counts as not set.
- A `default` in the schema is used when the variable is not set. `t.Optional(...)` makes a
  variable optional (`undefined` when not set).
- Variables you do not declare are ignored and are not on `env`.
- `secret: true` values are never printed (errors say `value hidden`) and do not show up in
  `Object.keys(env)`, `JSON.stringify(env)` or `console.log(env)`. Read them directly:
  `env.BETTER_AUTH_SECRET`.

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
| `X is invalid (value hidden)` | A `secret` value does not match its schema | Check the value; it is never printed |

## Related

- Create your app
- Plugins declare their own variables, checked the same way
- See and change them while you develop: [the env editor](/guides/devtools)
