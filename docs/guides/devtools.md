# Development tools: the env editor

`@temenosjs/devtools` shows every environment variable your app and its plugins declare, which ones are missing or invalid, and which file each value comes from, and lets you change them while you develop. You get two ways in: `tmn env` in the terminal, and a page in the browser while `tmn dev` runs. It is for development only. It never becomes part of your app.

![The env editor page: two variables of the resend plugin that need a value, then the app's variables, each with its input, its rules and where its value comes from](/guides/devtools/env-editor-light.png){.light-only .screenshot}
![The env editor page: two variables of the resend plugin that need a value, then the app's variables, each with its input, its rules and where its value comes from](/guides/devtools/env-editor-dark.png){.dark-only .screenshot}

## Add it

```bash
tmn add devtools --yes
```

This adds `@temenosjs/devtools` to `devDependencies`, names it in `tools` of `temenos.config.ts`, makes sure git ignores `.env.local`, and runs `bun install`. Without `--yes` it shows the changes and asks first. Nothing is added to `src/`:

```ts
// temenos.config.ts
import { defineProjectConfig } from 'temenos/cli'

export default defineProjectConfig({
  tools: ['@temenosjs/devtools'],
})
```

`tmn remove devtools` takes it out again.

## See the environment

```bash
tmn env
```

```text
NAME            OWNER   TYPE    VALUE              SOURCE      STATUS
LIBRARY_NAME    app     string  Riverside Library  .env        ok
FINE_PER_DAY    app     number  (default 5)        default     ok
LOAN_MODE       app     enum    relaxed            .env.local  ok
MAX_LOANS       app     number  (default 3)        default     ok
FINES_SECRET    app     string  •••••• (set)       .env        ok
RESEND_API_KEY  resend  string  (unset)            unset       invalid: RESEND_API_KEY is required

6 variables, 1 invalid. Files: .env.local, .env.
```

- Every variable declared with `defineEnv` (owner `app`) or by a plugin (owner: the plugin's name), in declaration order.
- `SOURCE` is where the value comes from: `environment` (the shell), a dotenv file (`.env.local`, `.env.development`, `.env`), the schema default, or `unset`.
- A secret shows `•••••• (set)` or `(unset)`, never its value.
- An invalid environment is listed, not fatal, so you can see every problem at once. If the app itself fails to load, `tmn env` says why and still lists what it could read.
- `tmn env --json` returns the same rows. A secret has `set` and `valid` but never a `value`.
- The password inside a URL value is hidden in the table and in `--json` (`postgres://library:••••••@localhost/loans`). The page in the browser, which is for editing the values, shows them.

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

`tmn env` only prints. The page runs while `tmn dev` runs, and `tmn dev` prints its address once:

```text
[devtools] env editor: http://127.0.0.1:4400/j6xaHRpd…/
```

Open that address in your browser. What stops the app from starting comes first, under **Needs fixing**; the other variables follow, grouped by the app or plugin that declares them. For each one you see its type, whether it is required or secret, what its schema allows (range, length, default and `description`) and where its value comes from.

- **Change a value**: type in the field, or pick from the list for a choice or a boolean, then press **Save** or Enter. Your app's own schema checks the value first. A refused value stays in the field with the reason under it, and nothing is written.
- **Change several at once**: with two or more changes, **Save all** writes them together and the app restarts once. If one is refused, none is written.
- **Go back**: the bin next to `.env.local` takes the variable out of that file, so the value from `.env` or the default applies again. The message that follows has **Undo**. For a secret the page asks first, because it cannot show you the value to put back.
- **Replace a secret**: type the new value. The current one is never shown.
- **Find one**: search with `/`, or use the lists on the left: what needs fixing, what is in `.env.local`, secrets, or one plugin.

A variable set in your shell says so, since the shell wins over every file. The page reads the environment again when you come back to it from your editor or terminal. It has a light and a dark theme and works on a narrow window.

![After saving both variables: "Every variable is valid", and a message that the app is restarting](/guides/devtools/env-editor-saved.png){.screenshot}

The terminal shows each change by name, never its value:

```text
[devtools] RESEND_API_KEY set in .env.local
[devtools] MAIL_FROM set in .env.local
Restarting the app: .env.local changed
```

`tmn dev` also restarts the app when you edit `.env`, `.env.local` or `.env.<name>` in your editor (not `.env.example`).

Options, in `temenos.config.ts`:

```ts
export default defineProjectConfig({
  tools: [['@temenosjs/devtools', { port: 4500, dashboard: true }]],
})
```

- `port`: 4400 by default, or `TMN_DEVTOOLS_PORT`. When it is taken, another free port is used.
- `dashboard: false` keeps `tmn env` and the restart on `.env` changes, without the page.

## Safety

| Rule | How |
|---|---|
| Never in your app or a production build | It is not imported by your code; `tmn build` bundles from `src/main.ts` only |
| Not in production, CI or containers | It refuses when `NODE_ENV=production`, when a CI variable is set (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI` and the like), or in a container (`/.dockerenv`, `/run/.containerenv`, Kubernetes, or a container cgroup). In a development container you trust, set `TMN_DEVTOOLS_ALLOW_CONTAINER=1`; production and CI cannot be allowed |
| Only `.env.local` | Changes go to `.env.local` with file mode `0600`, and only when git ignores it, so a secret is never committed |
| Your machine only | The page listens on `127.0.0.1` only |
| Hard to guess | The address has a random token; without it every request is `404` |
| No other site can use it | Requests with another `Host` are refused, and a change needs the page's own `Origin` and a JSON body |
| Secrets stay secret | Secret values are never sent to the browser, printed or logged |

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `NODE_ENV is production. devtools only runs in development.` (`REFUSED`) | `NODE_ENV=production` | Run it with your development settings |
| `this looks like CI (...)` (`REFUSED`) | A CI variable is set | Run it on your machine |
| `this looks like a container (...)` (`REFUSED`) | Docker, Podman, Kubernetes | In a development container you trust, set `TMN_DEVTOOLS_ALLOW_CONTAINER=1` |
| `X is invalid: ...` (`INVALID_VALUE`) | The value does not match the app's schema | Fix the value; nothing was written |
| `.env.local is not ignored by git, ...` (`NOT_IGNORED`) | A secret could be committed | Add `.env.local` to `.gitignore` |
| `X is not declared by the app or its plugins` (`UNKNOWN_VARIABLE`) | Only declared variables can be edited | Add it to `defineEnv` first |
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

- [The devtools package page](/reference/plugins/devtools)
- [Environment variables](/guides/environment-variables)
- [The CLI](/guides/cli)
