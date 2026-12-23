---
name: temenos-plugin
description: Create, test and prepare for publishing a Temenos JS plugin - either a feature plugin (routes, tables, events, jobs) or a provider for a Temenos JS contract (Mail, Sms, Push, Storage, Cache, Queue, ErrorTracker). Use when a user wants to integrate a new service with Temenos JS, reuse a feature across apps, or publish a temenos-plugin package.
---

# Write a Temenos JS plugin

## 1. Decide the kind

- **Provider plugin**: implements a contract so the app's `mail`/`sms`/`storage`/… use this
  service (e.g. an SMS gateway). Minimal: `provides` + a `setup` that calls `ctx.provide(Contract, implementation)`.
- **Feature plugin**: adds routes, tables, events, jobs, CLI commands (e.g. payments, audit log).
- **Local only?** If it's for one app, put it in `src/integrations/<name>.ts` and skip packaging.

## 2. Scaffold

```bash
tmn new plugin <name> --json      # creates a folder with the standard layout (name, src, tests, package.json)
```

Read the generated `src/index.ts` and the types of `definePlugin` in `node_modules/temenos` (or
`node_modules/temenos/llms.txt`) for the current fields.

## 3. Implement

- `definePlugin({ name, temenos: '^<major>', options, env, provides, tables, events, routes,
  jobs, health, setup, onStart, onStop, commands, openapi })` — every field optional.
- Routes served by a library behind one catch-all handler: hide that route (`detail: { hide: true }`)
  and return the library's OpenAPI `paths` (under the plugin prefix), `components` and `tags` from
  `openapi: (options) => ...`; the app's own entries win. Never hand-write OpenAPI for your own routes.
- Namespacing: routes under the plugin prefix, tables prefixed `<name>_`, error codes and event
  names prefixed with the plugin name.
- Read config only from `options` and declared `env` (validated at startup). Mark secrets
  `secret: true`.
- Outbound calls through `http` from `temenos` (timeouts, retries, requestId forwarding).
- Provide a `health` check if the plugin depends on an external service.
- Ship a skill so AI agents in user projects know how to use the plugin: `skills/<plugin name>/SKILL.md` with `name` equal to
  the folder and a description of when to use it (`tmn new plugin` creates one; fill it in). The name must not be one of the
  `temenos-*` kit skills. `tmn add` copies it into the user's `.agents/skills`; `tmn plugin check` validates it.

## 4. Test

- Feature plugins: `testApp(createApp().use(myPlugin(options)))` from `temenos/testing` — routes, events, jobs (the generated `src/<name>.test.ts` shows it).
- Provider plugins: run the shared contract suite for the contract you provide, e.g.
  `smsContract('my-sms', async () => startProvider(mySms(options), Sms))` from
  `temenos/testing/contracts` (also `cacheContract`, `mailContract`, `storageContract`,
  `queueContract`, `errorTrackerContract`, `flagsContract`), with a recorded or fake HTTP layer — never call real
  paid APIs in tests without the user's say-so.
- `tmn plugin check` must pass (package.json keyword and peer dependencies, the `temenos` range, the four files, secrets marked).
- A command for the user's terminal: `commands: [defineCommand({ name, summary, flags, run(ctx) })]` with `defineCommand` and `CliError` from `temenos/cli`; it runs as `tmn <plugin name> <command>` (it cannot prompt: use flags).

## 5. Package (when publishing)

- `package.json`: name `temenos-plugin-<name>` (or `@scope/temenos-plugin-<name>`), keyword
  `temenos-plugin`, `temenos` and `elysia` as **peerDependencies**, `files: ["dist", "skills", "README.md"]`.
- Build JS + `.d.ts`; `npm pack` and install the tarball into a scratch app to verify.
- Publishing to npm happens only when the user explicitly asks; they run or approve
  `npm publish` themselves.

## Rules

- Don't reach into Temenos JS internals; use only the public API.
- Don't add global side effects at import time; do setup in `setup`/`onStart`.
- Users must be able to change the prefix, disable routes and override them.
