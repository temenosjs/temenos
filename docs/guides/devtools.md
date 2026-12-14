# Development tools: the env editor

`@temenosjs/devtools` shows every environment variable of your app and its plugins, and lets you change them while you develop: `tmn env` in the terminal, and a page in the browser while `tmn dev` runs. It is for development only. It never becomes part of your app.

## Add it

```bash
bunx temenos add devtools --yes
```

This adds `@temenosjs/devtools` to `devDependencies`, names it in `tools` of `temenos.config.ts`, and makes sure git ignores `.env.local`. Nothing is added to `src/`:

```ts
// temenos.config.ts
import { defineProjectConfig } from 'temenos/cli'

export default defineProjectConfig({
  tools: ['@temenosjs/devtools'],
})
```

## See the environment

```bash
tmn env
```

```text
NAME          OWNER   TYPE    VALUE           SOURCE      STATUS
LIBRARY_NAME  app     string  City Library    .env        ok
FINE_PER_DAY  app     number  (default 5)     default     ok
FINES_SECRET  app     string  •••••• (set)    .env.local  ok
RESEND_API_KEY  resend  string  (unset)       unset       invalid: RESEND_API_KEY is required
```

- Every variable declared with `defineEnv` (owner `app`) or by a plugin (owner: the plugin's name), in declaration order.
- `SOURCE` is where the value comes from: the shell environment, a dotenv file (`.env.local`, `.env.development`, `.env`), the schema default, or `unset`.
- An invalid environment is listed, not fatal, so you can see every problem at once.
- `tmn env --json` returns the same rows. A secret has `set` and `valid` but never a `value`.

## Change a value

```bash
tmn env set FINE_PER_DAY=7 LOAN_MODE=relaxed
tmn env set FINES_SECRET          # asks for the value without showing it
tmn env unset FINE_PER_DAY
```

- The value is checked by the app's own schema before anything is written. A variable the app does not declare is refused.
- Changes are written only to `.env.local`, with file mode `0600`, and only when git ignores it.
- A running `tmn dev` restarts the app.
- A value typed on the command line stays in your shell history. Use `tmn env set NAME` (no `=`) or the page below for secrets.
- A variable also set in the shell keeps the shell's value (Bun reads the shell first); `tmn env set` warns you.

## The page in the browser

`tmn dev` prints an address once:

```text
[devtools] env editor: http://127.0.0.1:4400/3vJ0…/
```

The page lists the variables by owner, with an input for each (a number, a choice, text, or a hidden field for a secret). Saving checks the value, writes `.env.local`, and the app restarts. The port is 4400, or `TMN_DEVTOOLS_PORT`, or `tools: [['@temenosjs/devtools', { port: 4500 }]]`; when it is taken another free port is used.

## Safety

| Rule | How |
|---|---|
| Never in your app or a production build | It is not imported by your code; `tmn build` bundles from `src/main.ts` only |
| Not in production, CI or containers | It refuses when `NODE_ENV=production`, when CI variables are set, or in a container. In a development container you trust, set `TMN_DEVTOOLS_ALLOW_CONTAINER=1` |
| Your machine only | The page listens on `127.0.0.1` only |
| Hard to guess | The address has a random token; without it every request is `404` |
| No other site can use it | Requests with another `Host` are refused, and a change needs the page's own `Origin` and a JSON body |
| Secrets stay secret | Secret values are never sent to the browser, printed or logged |

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `devtools ... refuses to run` (`REFUSED`) | Production, CI or a container | Run it on your machine; in a trusted dev container set `TMN_DEVTOOLS_ALLOW_CONTAINER=1` |
| `.env.local is not ignored by git` (`NOT_IGNORED`) | A secret could be committed | Add `.env.local` to `.gitignore` |
| `X is not declared` (`UNKNOWN_VARIABLE`) | Only declared variables can be edited | Add it to `defineEnv` first |
| `unknown command 'env'` | The package is not installed | `bun install` |

## Write your own tool

A tool is a package whose default export comes from `defineTool` in `temenos/cli`. It can add top-level commands and run beside the app under `tmn dev`:

```ts
import { defineCommand, defineTool, describeEnv } from 'temenos/cli'

export default defineTool((options: { port?: number }) => ({
  name: 'loan-desk',
  commands: [
    defineCommand({
      name: 'overdue-check',
      summary: 'Check the fine settings',
      async run(ctx) {
        const { variables } = await describeEnv(ctx.cwd)
        return variables.filter((v) => v.name.startsWith('FINE_'))
      },
    }),
  ],
  dev(ctx) {
    ctx.log(`watching on port ${options.port ?? 4500}`)
    // ctx.restart('reason') stops the app gracefully and starts it again
    return () => ctx.log('stopped')
  },
}))
```

Users list it in `tools` of `temenos.config.ts`. A command name that clashes with a built-in command or another tool is refused.

## Related

- [Environment variables](/guides/environment-variables)
- [The CLI](/guides/cli)
