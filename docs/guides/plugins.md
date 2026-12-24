# Plugins

A plugin adds a feature to your app: a payment provider, an SMS service, a login system. You add one
with `.use()`, like everything else:

```ts include=snippets/plugins/plugin.ts#app
```

A plugin is a normal Elysia plugin plus information Temenos JS reads: its options, the environment
variables it needs, the contract it implements, and when it starts and stops.

## How a plugin fits in

<PluginFlow />

## The official plugins

Each one is added with `tmn add <name>`, which installs it, wires it into `src/app.ts` and adds the
environment variables it reads. Open one for its options, or [browse them all](/reference/plugins).

<ProviderWall />

## Write a plugin

```ts include=snippets/plugins/plugin.ts#plugin
```

Every field except `name` is optional.

| Field | Meaning |
|---|---|
| `name` | Lower-case letters, digits and dashes (`'text-local'`) |
| `temenos` | Semver range of Temenos JS versions the plugin works with. A mismatch stops startup and says which version to install |
| `options` | A `t.Object` schema. Defaults apply, a missing required option or a misspelled one stops startup with the option's name. Users pass them as `textLocal({ sender: 'READ' })` |
| `env` | Environment variables, validated like `defineEnv` (all problems listed at once; `secret: true` is never printed). Read them as `ctx.env` |
| `provides` | The contract(s) the plugin implements: `Database`, `Auth`, `Queue`, `Cache`, `Mail`, `Sms`, `Push`, `Storage`, `Search`, `Payments`, `Ai`, `Broker`, `Tracing`, `ErrorTracker`, `Flags` or `Realtime` |
| `routes` | A function from the options to your routes. Use the `prefix` option so users can move them |
| `jobs` | Jobs and cron definitions, mounted with the plugin |
| `health` | Return `false` or throw when the plugin's dependency is down; it gets the same context as `setup`. `/ready` answers 503 while it fails ([operations](operations.md)) |
| `setup`, `onStart`, `onStop` | Lifecycle (below) |
| `commands` | CLI commands made with `defineCommand` from `temenos/cli`. They run as `tmn <plugin name> <command>` in an app that uses the plugin ([CLI](cli.md)) |
| `tables`, `events` | Kept with the plugin; the database and event system connect to them in later releases |

## Testing a provider

`temenos/testing/contracts` has one shared test suite per contract: `cacheContract`, `mailContract`,
`smsContract`, `pushContract`, `storageContract` and `queueContract`. Call the one for your contract in your plugin's
test file and your provider is held to the same behaviour as every other:

```ts
import { Cache } from 'temenos'
import { cacheContract, startProvider } from 'temenos/testing/contracts'
import { myCache } from '../src'

cacheContract('my-cache', async () => {
  const { provider, stop } = await startProvider(myCache({ url }), Cache)
  return { provider, stop }
})
```

`startProvider(plugin, Contract)` starts the plugin inside a real app and returns what it provided.
Providers that send something out (`mailContract`, `smsContract`, `pushContract`) take a `failNext()` that makes the
next send fail, so the suite can check the failure is thrown. A queue that runs its own workers needs
nothing more; one that runs jobs only when asked passes `drain(job)`, and `features: { delay, retry }`
turns off the tests for what it does not do. The suites import `bun:test`: use them in test files only.

## Providing a contract

An app talks to a small contract (`Sms`, `Mail`, …), never to a vendor. A provider plugin lists the
contract in `provides` and registers its implementation in `setup`:

```ts
setup: ({ provide }) => provide(Sms, { send: async ({ to, template }) => { /* ... */ } })
```

Only one plugin may provide a contract; a second one stops startup naming both. Declaring
`provides: Sms` without calling `provide(Sms, …)` is an error, as is providing a contract you did not
declare. The `Auth` provider supplies the logged-in user; an `ErrorTracker` provider receives every
unexpected error with the request id.

## Lifecycle

- Plugins start in the order of `.use()`. For each one `setup` runs, then `onStart`. List a plugin that
  provides a contract before a plugin that needs it.
- Start happens once per app, when the server starts listening or on the first request, whichever
  comes first.
- When `setup` or `onStart` throws as the server starts listening, the error is logged with the plugin's
  name, the plugins that already started are stopped, and the process exits with code `1`. An app never
  keeps serving with a plugin missing. Served through `handle()` (tests), the request fails instead.
- When the app stops, `onStop` runs in reverse order. A hook that throws is logged and the rest still run.
- The context passed to the hooks has `name`, `options`, `env`, `logger` (with the plugin name on every
  line), `app` and `provide`.

## Ship a skill for AI agents

A plugin can teach AI coding agents how to use it. Put a skill in the package:

```
skills/<name>/SKILL.md        (and any files it refers to, such as skills/<name>/references/...)
```

```markdown
---
name: ledger
description: How to use the ledger plugin in a Temenos JS app - its options, environment variables and what not to do. Use when an app uses or should use ledger.
---
```

- `name` must equal the folder name; the description says what the skill is for and when to use it.
- Add `"skills"` to `files` in `package.json`, or npm leaves the folder out of the package.
- `tmn new plugin <name>` creates one to fill in, and `tmn plugin check` validates it.
- When a user runs `tmn add`, after `bun install`, the skill is copied into the app's `.agents/skills` (and shows through
  `.claude/skills`); `tmn remove` deletes it again. `tmn ai update` refreshes it when you ship a new version. For a
  package outside `@temenosjs/`, `tmn ai update` asks the user before it installs the skill the first time; with no
  terminal and no `--yes` it skips the skill and says so. A package counts as official only when its dependency name is
  `@temenosjs/<name>`, its version is a plain range (not an alias, a file, a git or a URL reference), the installed
  package calls itself by that name, and it is installed in the project (or its workspace). The app's
  `temenos.lock.json` records which package owns the skill, so a skill the user wrote themselves is never touched; an
  entry there does not stand for the user's yes.
- A skill whose name is one of Temenos JS's own (`temenos-debug`, ...), another plugin's, or a folder the user already has is
  skipped, with the reason. Name yours after the plugin.
- Projects that chose no AI kit (`tmn new --no-ai`) get no skills.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `Plugin 'x' needs temenos ^2.0 but 1.4.0 is installed` | Version mismatch | Upgrade Temenos JS or the plugin |
| `Plugin 'x': invalid options. apiKey: is required` | A required option is missing | Pass it: `x({ apiKey })` |
| `Plugin 'x': unknown option 'prefx'` | A typo | Use one of the listed options |
| `Mail is provided by both 'resend' and 'ses'` | Two providers of one contract | Install only one |
| `Plugin 'x' declares provides: Mail but setup did not call provide(...)` | Missing `provide` call | Call `ctx.provide(Mail, …)` in `setup` |
| `Plugin 'x' is added twice` | Two `.use(x())` | Use it once |

## Related

- Environment variables
- Routes
- Errors
