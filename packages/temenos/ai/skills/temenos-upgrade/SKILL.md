---
name: temenos-upgrade
description: Upgrade a project to a newer version of Temenos JS and its plugins safely - read release notes, update packages, run provided codemods, refresh the AI kit, fix breaking changes and verify with doctor and tests. Use when a user asks to upgrade Temenos JS, an @temenosjs plugin, or Elysia in a Temenos JS app.
---

# Upgrade Temenos JS

1. **Check the current state:** `tmn doctor --json` and `tmn test`. If tests already fail, tell the
   user and fix or confirm before upgrading.
2. **See what the project has:** `tmn upgrade --json` reports the installed and wanted versions of
   `temenos` and every `@temenosjs/*` package, the codemods still pending, and the steps. It changes
   nothing and makes no network request. To see newer releases run `bun outdated`
   (or `npm view temenos dist-tags`).
3. **Read the release notes** between the installed and target versions (the package's
   `CHANGELOG.md` after install, or the docs site's upgrade guide). List breaking changes for
   the user before changing code if any exist. Behaviour changes to look for, from 0.1 to 0.2:
   a `resource()` `PATCH` on a table with `version()` now requires the `version` the client read
   (`400` without it), so update clients and tests; a plugin that fails to start now stops the
   process with exit code 1 instead of leaving a server that answers 500.
4. **Update together:** `bun update temenos @temenosjs/<plugin> ...` for every Temenos JS package in
   `package.json` (official plugins move with core). Update `elysia` only within the range
   Temenos JS declares as a peer dependency.
5. **Run codemods:** `tmn upgrade --codemods` prints a diff of every file it would change and
   asks; add `--yes` once you have read it. `temenos.lock.json` records which ran: commit it.
   A codemod that fails changes nothing. Before `--yes`, read `hints` in `tmn upgrade --json`
   ("Worth a look"): file and line of code a newer API does for you (`currentRequest()`,
   `onFailure`, `t.Boolean()` in `defineEnv`, `tmn openapi --check`) or whose behaviour changed
   (a POST that sets `200`). Nothing is changed for those; adopt the API where it fits, check the
   tests the behaviour change touches, and list the rest for the user. They stop showing once
   `--yes` records them.
6. **Refresh the AI kit:** `tmn ai update`, so `AGENTS.md`, the skills and `llms.txt` match the
   new version.
7. **Fix** remaining type errors and test failures using the new `node_modules/temenos` types.
8. **Verify:** `tmn doctor --json`, `tmn test`, `tmn routes --json` (compare with before for
   unintended route or access changes), `tmn db generate --json` (new framework tables, for
   example the outbox, arrive as migrations: read them).
9. **Report:** versions before -> after, breaking changes handled, migrations to run in other
   environments, anything the user must check manually, and the hints left as they were.

Never run migrations against non-local databases or deploy as part of an upgrade unless asked.
