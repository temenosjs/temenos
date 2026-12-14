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
