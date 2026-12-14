# Using published Temenos in a project

## New project

```bash
bunx temenos@latest new <app> --yes   # or @next for prereleases
```
The AI kit is installed by default; from then on, agents in that project follow its
`AGENTS.md` and `.agents/skills/temenos-*` skills (new app, feature, plugin, upgrade, debug).

## Existing project (moving onto Temenos)

1. Ask which project and confirm it's under version control with a clean tree; work on a branch.
2. `bun add temenos@<version> @temenosjs/<plugins>@<version>` (match versions);
   `elysia` within Temenos's peer range.
3. `tmn ai install` to add `AGENTS.md`, skills and `llms.txt` references.
4. Migrate incrementally, one module at a time, following the project structure
   (`AGENTS.md`): move existing routes into `src/modules/<name>/` with the 4 files, replace
   hand-written error handling with `errors({...})`, validation with schemas, wiring with `.use()`.
5. After each module: `tmn test`, `tmn doctor --json`, compare `tmn routes` with the old
   routes (paths, auth) so clients don't break.
6. Report progress per module; don't change public API paths or response shapes without the
   user's approval.

## Trying an unreleased build in a project (before publishing)

- `npm pack` in the Temenos repo and `bun add /path/to/temenos-x.y.z.tgz` in the project, or
- `bun link` from `packages/temenos` and `bun link temenos` in the project.
Remove links before committing the project (`package.json` must point to a registry version).

## Upgrading later

Use the `temenos-upgrade` skill shipped in the project's AI kit.
