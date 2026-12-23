# Write and publish a plugin

Package an integration so any Temenos JS app can add it with `.use()`: a provider for a contract such as `Sms`, or a feature with its own routes. This page is the path from an empty folder to a published package. The pieces are explained in [Plugins](/guides/plugins) and [the CLI guide](/guides/cli).

## 1. Create the package

```bash
bun add -g temenos    # once: installs the tmn command
tmn new plugin fines
cd temenos-plugin-fines
bun install
bun test
```

`tmn new plugin fines` writes a package ready to publish: `package.json` with the `temenos-plugin` keyword and `temenos` and `elysia` as peer dependencies, `src/index.ts` with the `definePlugin` call, the same four files as a module, a README, and a skill folder for AI agents. It has one route, one option (`prefix`) and one command, with two passing tests, so there is something to run.

## 2. Decide what it is

| It is | Do this |
|---|---|
| A provider of a contract (`Mail`, `Sms`, `Cache`, ...) | Set `provides`, and call `provide(Contract, implementation)` in `setup` ([Providing a contract](/guides/plugins#providing-a-contract)) |
| A feature with routes | Set `routes` to a function of the options, and keep a `prefix` option so users can move them |
| An addition to the CLI | Set `commands` with `defineCommand` ([Commands a plugin adds](/guides/cli)) |
| A library that serves its own routes behind one handler | Hide the catch-all route with `detail: { hide: true }` and set `openapi` to return its OpenAPI `paths`, `components` and `tags`, so `/docs` lists the real routes |

`openapi` receives the resolved options (use the `prefix` in the paths), runs once when `/docs/json` is first asked for and never when the docs are off. Paths, components and tags the app already documents win; a hook that throws is logged and left out.

Read secrets from `env` with `secret: true`, never from options, so they are checked at startup and kept out of logs. Name the package `temenos-plugin-<name>` so people can find it.

## 3. Test it

A plugin is tested like an app: start it, call it. For a provider, the shared contract suites hold it to the same behavior as the official ones ([Testing a provider](/guides/plugins#testing-a-provider)).

## 4. Check it

```bash
tmn plugin check
```

One line per check: the package fields, the `definePlugin` export and the `temenos` range it declares, the package name and the four files. A failing check exits 1 and says what to change.

## 5. Teach AI agents how to use it

Fill in `skills/<name>/SKILL.md`: what the plugin is for, its options and environment variables, what not to do. When a user runs `tmn add`, the skill is copied into their project ([Ship a skill](/guides/plugins#ship-a-skill-for-ai-agents)). Keep `skills` in the `files` list of `package.json`.

## 6. Publish

Publish to npm as for any package, with the version your changes deserve. Because the plugin's peer range names the Temenos JS versions it works with, an app on an unsupported version stops at startup with a message that says which version to install.

## Related

- [Plugins](/guides/plugins)
- [Plugins and contracts](/guides/concepts-plugins)
- [The CLI guide](/guides/cli)
