# Temenos Devtools — capability report and plan

> `@temenosjs/devtools` (`plugins/devtools`): a development-only package, added with
> `tmn add devtools`. v0.1 is an env editor: `tmn env` and a local dashboard served by `tmn dev`.
> The owner's ask (2026-12-14): first check whether the core's public API already lets a plugin do
> the three things below, report what exists and what is missing, propose the smallest public
> additions as ADRs, then plan v0.1. Examples use the library domain (books, members, loans, fines).

The package name is `@temenosjs/devtools`, not `@temenos/devtools`: the `@temenos` npm scope
belongs to another account and every official package is `@temenosjs/*` (ADR-089).

## 1. Summary

| # | Capability | Exists today? | Missing piece | Proposal |
|---|---|---|---|---|
| 1 | Read every env definition (app + plugins) with type, default, secret flag, owner, current value and source | **Partly.** Names and `secret` of a plugin's own variables only | The app's `defineEnv` schema is unreachable; type, default, owner, value and source are not recorded anywhere public; an invalid env makes `defineEnv` exit the process, so a tool cannot even list what is wrong | ADR-093: `describeEnv()` in `temenos/cli` |
| 2 | Add CLI commands and hook into `tmn dev` | **Partly.** Plugins add commands, but only as `tmn <plugin> <command>` and only through `app.use(...)` | Top-level commands (`tmn env`); a way to register a tool without putting it in app code; any `tmn dev` hook | ADR-094: project tools in `temenos.config.ts` (`defineTool`) |
| 3 | Trigger a dev-server restart | **No** | `tmn dev` is `bun --watch <entry>` with no handle; Bun's watcher does not restart on a `.env*` change (checked with Bun 1.4.4) | ADR-094: `DevContext.restart()` |

Recommendation: **land both ADRs before the 1.0 API freeze**, in the next core minor (`temenos`
0.2.0, which is already due for the Dockerfile and request-path changesets), not in 1.1. Reasons
in §4.

## 2. What exists (checked against `main` at 827eb1d)

### 2.1 Env definitions

- `defineEnv(schema, { source? })` (`packages/temenos/src/env/define-env.ts`) validates once at
  import time and returns a frozen object. Secrets are non-enumerable and registered for log
  redaction.
- It keeps `{ name, secret }[]` per env object in a `WeakMap` (`getEnvMeta`), which is **internal**
  (not exported from any entry point).
- A plugin's variables come from `definePlugin({ env })`. The factory calls `defineEnv` and puts
  `{ name, secret }[]` on `plugin.pluginMeta.env`. `PluginMeta` is public, so a caller holding
  the plugin instance can read names and secret flags of that plugin only.
- The app's own env (`src/config/env.ts`) is a module export. Nothing links it to the app, so no
  tool can find it except by importing that file by convention, and then it gets values, not the
  schema.
- Not recorded anywhere: the schema's type, its default, whether it is optional, the owning
  plugin for the app object, and where each value came from.
- **On an invalid environment `defineEnv` prints and calls `process.exit(1)`** (unless a `source`
  is passed). The inspect worker that `tmn` uses to load the app dies with it, so a tool cannot
  load the app to show which variable is wrong: exactly the state an env editor most needs to
  handle.
- Sources: Bun loads dotenv files itself. Verified with Bun 1.4.4: priority is shell
  environment > `.env.local` > `.env.<NODE_ENV>` (`development` when unset) > `.env`;
  `.env.local` is skipped when `NODE_ENV=test`. Bun records no source per key.
- `tmn` itself is a Bun process started in the project, so it has already loaded the dotenv
  files into its own `process.env`, and every child it starts (`tmn dev`, the inspect worker)
  inherits those values **as shell variables**, which beat the child's own dotenv loading. A
  restarted child would keep the old value after `.env.local` changes. Any restart design must
  strip the dotenv-loaded keys before spawning.

### 2.2 CLI commands and `tmn dev`

- `definePlugin({ commands })` with `defineCommand` from `temenos/cli` (ADR-069). The CLI loads
  the app in a worker, reads the commands from the app's store, and runs them **inside the worker**
  as `tmn <plugin> <command>`. So a plugin's commands exist only if the plugin is in `app.use(...)`,
  which is app code, and they cannot be top-level (`tmn env` is impossible; `tmn devtools env` is
  the closest).
- `temenos.config.ts` (`defineProjectConfig`) accepts only `app`, `entry`, `srcDir`,
  `validation`; unknown keys are rejected.
- `tmn dev` (`packages/temenos/src/cli/commands/run.ts`) spawns `bun --watch <entry>` and waits.
  There is no hook, no event, no way for anything to run beside it.

### 2.3 Restart

- None. The only restart is Bun's file watcher on the import graph. It ignores `.env*` files
  (tested: changing `.env.local` under `bun --watch` does not restart). Touching a source file
  would work but is a hack that edits user code.

## 3. Proposed additions (smallest public surface)

Both additions go in `temenos/cli`, the entry point for tooling, so the main `temenos` entry point
(what apps import) does not grow. All are additive: no existing signature changes.

### 3.1 ADR-093: `describeEnv()`

```ts
import { describeEnv } from 'temenos/cli'

const env = await describeEnv(cwd, { values: { FINE_PER_DAY: '15' } }) // values: optional, to check an edit
env.variables // EnvVariableInfo[]
env.files     // the dotenv files Bun would load, highest priority first
env.loaded    // false when the app failed to load for another reason (error says why)
```

```ts
interface EnvVariableInfo {
  name: string
  owner: string               // 'app' or the plugin's name
  type: string                // 'string' | 'number' | 'integer' | 'boolean' | 'list' | 'enum' | 'object' | 'unknown'
  schema: unknown             // the schema as JSON (no symbols), for a form
  default: unknown            // undefined when there is none, or when the variable is secret
  required: boolean           // no default and not optional
  secret: boolean
  set: boolean                // a non-empty value is present
  value: string | undefined   // the raw value; always undefined for a secret
  source: 'environment' | '.env' | '.env.local' | `.env.${string}` | 'default' | 'unset'
  valid: boolean
  problem: string | undefined // the same text defineEnv prints; never contains a secret value
}
```

- Loads the app in the existing inspect worker in a new **collect mode**: `defineEnv` records every
  variable with its owner and problems instead of exiting. Nothing changes for a normal start.
- `values` are passed to the worker through its environment (never on the command line, where
  `ps` would show a secret) and validated exactly as a start would, including plugin env. This is
  how an edit is validated by the schema without exposing schemas to a second validator.
- `source` is computed from the files Bun would load and the environment `tmn` was started with
  minus the keys those files set.
- Secret values never leave the worker. The answer has `set` and `valid` for them, nothing more.

### 3.2 ADR-094: project tools (`defineTool`, `tools`, `DevContext.restart`)

```ts
// temenos.config.ts (read only by tmn; never imported by the app or bundled by tmn build)
export default defineProjectConfig({
  tools: ['@temenosjs/devtools'],                  // or ['@temenosjs/devtools', { port: 4400 }]
})
```

```ts
// in a tool package
import { defineTool } from 'temenos/cli'

export default defineTool((options: { port?: number }) => ({
  name: 'devtools',
  commands: [envCommand],                          // top-level: `tmn env`
  async dev(ctx) {                                 // runs inside `tmn dev`, beside the app
    const server = await startDashboard(ctx, options)
    return () => server.stop()                     // called when `tmn dev` stops
  },
}))
```

```ts
interface Tool {
  name: string
  commands?: readonly Command[]
  dev?(ctx: DevContext): void | (() => unknown) | Promise<void | (() => unknown)>
}
interface DevContext {
  readonly root: string
  readonly config: ResolvedProjectConfig
  /** Stops the app gracefully (SIGTERM, waits) and starts it again with fresh dotenv files. */
  restart(reason: string): Promise<void>
  log(text: string): void
}
```

- Tools are named by **package name**, imported lazily by `tmn` only when a tool command or
  `tmn dev` runs. A production install (`bun install --production`, as in the generated
  Dockerfile) does not have dev dependencies; `tmn db migrate` in that image must keep working,
  so a missing tool is skipped (with a note under `tmn dev`, an error only when its own command
  is asked for).
- Tool commands are top-level and run in the `tmn` process (not in the app worker). A name that
  clashes with a built-in command or another tool is a `CONFIG_INVALID` error.
- `tmn dev` keeps `bun --watch` for source changes and adds the restart handle. It spawns the app
  with the dotenv-loaded keys stripped (§2.1), so a restart reads `.env.local` again.
- A tool can never be reached from app code: there is nothing to `app.use`, and the app never
  imports `temenos.config.ts`.

## 4. 1.0 before publishing, or 1.1?

**Before the 1.0 freeze**, shipped now in `temenos` 0.2.0:

1. Both are additive and small, so they fit any version, but `devtools` cannot be published
   without them, and the owner wants it published now.
2. The plugin and CLI APIs are the ones DESIGN §19 asks to keep most stable. Shipping these during
   0.x lets the first real consumer (devtools) shake them out while a change is still cheap; in
   1.1 a mistake would be frozen until 2.0.
3. They fix a latent 1.0 bug regardless of devtools: a `tmn dev` child inherits dotenv values as
   shell variables (§2.1).

Under semver the plugins' peer range `^0.1.0` does not include 0.2.0, so changesets gives every
`@temenosjs/*` plugin a patch release with the new peer range (checked with `changeset status`).

## 5. v0.1 plan: the env editor

### 5.1 `tmn env`

| Command | Does |
|---|---|
| `tmn env` | Table: name, owner, type, required, default, source, value (secrets `••••••` with set/unset), status |
| `tmn env --json` | Same rows as JSON; secrets have no `value` key, only `set` and `valid` |
| `tmn env set KEY=VALUE [KEY=VALUE ...]` | Validates with `describeEnv({ values })`, refuses unknown names, writes `.env.local`; a running `tmn dev` restarts |
| `tmn env unset KEY` | Removes a key from `.env.local` |

A value given on the command line ends up in shell history; the docs say so and suggest the
dashboard for secrets. `tmn env set KEY` with no `=` reads the value from stdin without echo.

### 5.2 Dashboard

- Started by `tmn dev` through the tool's `dev` hook, on its own port (default 4400; another free
  port if taken), printed once as `http://127.0.0.1:4400/<token>/`.
- One page without external assets, built from `tools/env-editor` with the user dashboard's components
  (ADR-168): what needs fixing first, then the variables by owner, an input per variable
  (type-aware; secrets write-only), the validation result inline, several changes saved at once.
- Edits go through the same `describeEnv({ values })` check and the same `.env.local` writer as the
  CLI.

### 5.3 Writes

- Only `.env.local` in the project root. Refused when git does not ignore it
  (`git check-ignore`; without git, `.gitignore` must name it). The generated `.gitignore`
  already ignores `.env.*`.
- Atomic: write a temp file with mode `0600` in the same folder, rename over, `chmod 0600`.
- Values are quoted so Bun reads back exactly what was typed (verified against Bun's parser: `$`
  is escaped, single quotes by default, backticks when the value has a `'`); a value with a
  newline or NUL is refused. A round-trip test reads the file back with Bun itself.
- Unrelated lines and comments in `.env.local` are kept.

### 5.4 Safeguards

| Rule | How |
|---|---|
| Never in app code | No Elysia plugin, no runtime export; registered in `temenos.config.ts`; a test asserts the package exports only the tool |
| Never in production builds | `tmn build` bundles from the entry; the config is never imported; a test greps a built bundle |
| Refuse in production | `NODE_ENV=production` → every devtools command and the dashboard refuse |
| Refuse in CI | `CI` (and the usual provider variables) set → refuse |
| Refuse in containers | `/.dockerenv`, `/run/.containerenv`, `KUBERNETES_SERVICE_HOST`, or a container cgroup → refuse. Dev containers can opt in with `TMN_DEVTOOLS_ALLOW_CONTAINER=1` (production and CI cannot) |
| Loopback only | `Bun.serve({ hostname: '127.0.0.1' })`; never `0.0.0.0` or `localhost` (which may resolve to `::1` or more) |
| Random URL token | 32 random bytes, base64url, in the path; compared in constant time; a wrong token is a bare 404 |
| Host check | `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding) |
| Origin check | Every non-GET needs `Origin: http://127.0.0.1:<port>` (or `localhost`), and `Content-Type: application/json` |
| Secrets masked | Never sent to the browser or printed; `--json` has no `value` for them |
| Never logged | The dashboard logs method, path without the token, and status only; writes log the key name |
| Headers | `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, a strict CSP with a nonce, `X-Frame-Options: DENY` |

### 5.5 Tests (fixtures only)

`describeEnv` (app + plugin owners, types, defaults, sources from each file, invalid env collected
not exited, secrets never in output, `values` validation); tools in config (lazy load, missing
package, name clash); `tmn dev` restart (strip dotenv keys, a changed `.env.local` value reaches
the restarted child, graceful stop); devtools: every safeguard row above has a test, the writer
round-trips through Bun, `0600`, unknown key refused, gitignore check, token/Host/Origin rejections.

## 6. Later: microservices tabs

`design/MICROSERVICES.md` dropped its devtools tabs because no devtools package existed (ADR-092).
Once v0.1 ships, the dashboard is the natural host for them: a tool already runs beside every
service under `tmn dev` with a loopback, token-guarded page. A later version could add a panel per
concern (`tmn dlq`, sagas, local traces, service map) by reading the same data those CLI commands
read. That needs its own ADR (a panel extension point for tools) and is not part of v0.1.
