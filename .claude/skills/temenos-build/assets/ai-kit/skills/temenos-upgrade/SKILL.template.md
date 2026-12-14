---
name: temenos-upgrade
description: Upgrade a project to a newer version of Temenos and its plugins safely - read release notes, update packages, run provided codemods, refresh the AI kit, fix breaking changes and verify with doctor and tests. Use when a user asks to upgrade Temenos, an @temenosjs plugin, or Elysia in a Temenos app.
---

# Upgrade Temenos

1. **Check the current state:** `tmn doctor --json`, `tmn test`. If tests already fail, tell the
   user and fix or confirm before upgrading.
2. **See what's available:** `npm view temenos version`, `npm view temenos dist-tags`, and the
   same for each `@temenosjs/*` plugin in `package.json`.
3. **Read the release notes** between the installed and target versions (the package's
   `CHANGELOG.md` after install, or the docs site's upgrade guide). List breaking changes for
   the user before changing code if any exist.
4. **Update together:** `bun add temenos@<target> @temenosjs/<plugin>@<target> …`
   (official plugins share the major version with core). Update `elysia` only within the range
   Temenos declares as a peer dependency.
5. **Run codemods** if the upgrade guide lists any: `tmn upgrade --codemods` (shows a diff first).
6. **Refresh the AI kit:** `tmn ai update` so `AGENTS.md`, skills and `llms.txt` match the new version.
7. **Fix** remaining type errors and test failures using the new `node_modules/temenos/llms.txt`.
8. **Verify:** `tmn doctor --json`, `tmn test`, `tmn routes` (compare with before for unintended
   route or access changes), `tmn db generate` (new framework tables/migrations, e.g. outbox).
9. **Report:** versions before → after, breaking changes handled, migrations to run in other
   environments, anything the user must check manually.

Never run migrations against non-local databases or deploy as part of an upgrade unless asked.
