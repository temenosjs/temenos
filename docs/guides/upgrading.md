# Upgrade Temenos

How to move an app to a new Temenos release, with the least surprise. Temenos uses semantic versioning, and a release that asks something of your code ships a codemod that does it for you.

## The usual upgrade

```bash
bun outdated                                  # what is newer
bun update temenos @temenosjs/drizzle ...       # the packages you use, together
bunx tmn upgrade                              # what the release needs; changes nothing
bunx tmn upgrade --codemods                   # shows the diff of the pending codemods, then applies on yes
bunx tmn doctor
bun test
```

Update `temenos` and every `@temenosjs/*` package in one command: `tmn doctor` (`plugin-versions`) reports a plugin made for a different `temenos` release (its `temenos` peer range does not include the installed one). Plugins have their own version numbers, so `@temenosjs/drizzle` 0.1.1 next to `temenos` 0.2.0 is normal.

## What `tmn upgrade` shows

- the installed and wanted version of `temenos` and each `@temenosjs/*` package;
- the codemods that are still pending;
- the steps to take.

It makes no network request and changes nothing. Add `--codemods` to run them.

## Codemods

A codemod is a change a release asks of your code, such as a renamed function or a moved import, written once by the release so you do not do it by hand.

- They show the diff first and apply with `--yes` or when you answer yes. A codemod that fails changes no file.
- The ids of the ones already applied are in `temenos.lock.json`. **Commit that file.**
- `tmn new` writes it with every codemod of the release, because a new app is already up to date. An older project without it counts every codemod as pending, and codemods do nothing on code that is already up to date.

## The AI kit

After upgrading, refresh the instructions your coding agent reads:

```bash
bunx tmn ai update
```

It shows the diff of `AGENTS.md` and the skills before it changes a file. Only the block between the `temenos:begin` and `temenos:end` markers is Temenos's; your own rules are never touched.

## Versions of Elysia and Bun

- Temenos supports a range of Elysia versions (a peer dependency). `tmn doctor` reports an Elysia that is outside it.
- Bun must be 1.2 or newer.

## What each release changed

The [Changelog](/reference/changelog) lists every release: what was added, what changed and what needs your attention. Breaking changes are called out at the top of a release.

## From 0.3 to 1.0

1.0 changes no API: an app on 0.3.2 runs on 1.0 as it is. Only the version ranges change, because `^0` never installs 1.0:

```bash
bun add temenos@next @temenosjs/drizzle@next ...   # the release candidate, every package you use
bunx tmn doctor
```

Once 1.0.0 is out, use `@latest` in place of `@next`. A plugin you wrote declares `temenos: '^1'` in `definePlugin` and `"temenos": "^1.0.0-0"` as its peer dependency while 1.0 is a release candidate (`^1` alone never matches a prerelease).

## From 0.2 to 0.3

0.3 is the API that 1.0 freezes. Most apps need nothing beyond the usual upgrade. Check these:

| You use | Change | Done for you? |
|---|---|---|
| `database` from `@temenosjs/mongodb` | It is now `mongoDatabase` | Yes: the `mongodb-database-rename` codemod changes the import to `mongoDatabase as database` |
| `sasUrl`, `sharedKey` (azure-blob), `encodePath`, `signedUrl` (gcs), `retryDelayMs`, `TIERS` (rabbitmq), `retryDelayMs`, `queueName` (sqs), `kyselyClassifier`, `prismaClassifier`, `mongoClassifier` | Removed: they were internal. Use `storage.signedUrl()` for links | No: remove the import |
| A `webhook` option built by hand (`{ provider, check, release }`) | Use `verifyWebhook()`. For a secret known only later, pass a function: `verifyWebhook('stripe', () => secret)` | No |
| `import type { Static } from '@sinclair/typebox'` | Still works; `import type { Static } from 'temenos'` is now available and preferred | Not needed |

New and optional:
- `ttl` (cache), `expiresIn` (storage) and `heartbeat` (realtime) accept a duration such as `'10m'`. Numbers still mean seconds.
- `http.create()` is typed (`HttpClient`), so a mistyped method is a compile error.
- The `Flags` and `Realtime` provider contracts are experimental, which matters only if you write a provider for them. `flags.*` and `realtime.*` in apps are stable.

Every public type is listed in the repository's `api/` folder. A change there is visible in the release's pull request.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `plugin-versions` warns | A `@temenosjs/*` plugin was made for another `temenos` release | Update them together |
| Every codemod shows as pending | `temenos.lock.json` is missing or not committed | Run `tmn upgrade --codemods`; codemods leave up-to-date code alone, then commit the lock file |
| A codemod fails | The file is in a shape the codemod cannot edit | Nothing was changed; make the edit by hand as the release notes say |

## Related

- [The `tmn upgrade` command](/guides/cli)
- [Changelog](/reference/changelog)
- [Build with AI](/guides/build-with-ai)
