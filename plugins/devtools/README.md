# @temenosjs/devtools

Shows every environment variable your app and its plugins need, says which are missing or wrong, and lets you set them, in the terminal or in the browser. It is for development only and never becomes part of your app.

Use it when you clone a project and wonder what goes in `.env`, or when a plugin complains about a variable.

## Install

```bash
bunx temenos add devtools
```

This adds the package to `devDependencies`, names it in `tools` of `temenos.config.ts`, and makes sure git ignores `.env.local`. Nothing is added to `src/`.

## Usage

### In the terminal

```bash
tmn env
```

```text
NAME            OWNER   TYPE    VALUE              SOURCE      STATUS
LIBRARY_NAME    app     string  Riverside Library  .env        ok
FINE_PER_DAY    app     number  (default 5)        default     ok
FINES_SECRET    app     string  •••••• (set)       .env        ok
RESEND_API_KEY  resend  string  (unset)            unset       invalid: RESEND_API_KEY is required
```

`OWNER` is your app or the plugin that asks for it, and `SOURCE` is the file the value comes from. A secret's value is never shown.

```bash
tmn env set FINE_PER_DAY=7     # checked by your app's own rules first
tmn env set RESEND_API_KEY     # asks for a secret without showing it
tmn env unset FINE_PER_DAY
tmn env --json                 # for a script
```

Changes go to `.env.local` only, and a running `tmn dev` restarts the app.

### In the browser

While `tmn dev` runs it prints an address:

```text
[devtools] env editor: http://127.0.0.1:4400/j6xaHRpd…/
```

Open it to see the same list as a form, with a field that fits each type. **Save** checks the value and restarts the app.

## Options

Give them in `temenos.config.ts`:

```ts
// temenos.config.ts
defineProjectConfig({
  tools: [['@temenosjs/devtools', { port: 4500, dashboard: true }]],
})
```

| Option | Default | What it does |
|---|---|---|
| `port` | `4400` | The page's port. Another free one is used when it is taken |
| `dashboard` | `true` | `false` leaves the page out and keeps `tmn env` |

## Environment variables

| Variable | What it is |
|---|---|
| `TMN_DEVTOOLS_PORT` | The page's port, for you alone |
| `TMN_DEVTOOLS_ALLOW_CONTAINER` | `1` allows it in a development container you trust |

## Is it safe?

- It refuses to run in production, in CI and in containers.
- The page listens on your own machine only, behind a random address, and other sites cannot use it.
- Secrets are never sent to the browser, printed or logged.
- It writes `.env.local` only when git ignores it, readable by you alone.

## When it fails

| What you see | Why | Fix |
|---|---|---|
| `unknown command 'env'` | The package is not installed | `bun install` |
| `this looks like a container` | It runs in Docker or the like | In a development container, set `TMN_DEVTOOLS_ALLOW_CONTAINER=1` |
| `X is not declared by the app or its plugins` | Only declared variables can be set | Add it to `defineEnv` first |
| `.env.local is not ignored by git` | A secret could be committed | Add `.env.local` to `.gitignore` |
| Your change has no effect | The variable is also set in the shell, which wins | Unset it there |

To take it out again, run `bunx temenos remove devtools`.

See the [env editor guide](https://temenosjs.github.io/temenos/guides/devtools).
