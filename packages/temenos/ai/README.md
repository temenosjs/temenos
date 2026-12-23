# Temenos JS AI kit

What Temenos JS ships so that any AI coding agent can build and grow an app correctly (DESIGN §22).
This folder is part of the `temenos` package (`files: ["ai"]`); `tmn new` and `tmn ai install`
copy it into a user's project (`src/cli/ai-kit.ts`).

```
AGENTS.app.md                      -> AGENTS.md in the project ({{placeholders}} filled by tmn new)
skills/<name>/SKILL.md             -> .agents/skills/<name>/SKILL.md
                                      (.claude/skills mirrors it; CLAUDE.md contains "@AGENTS.md")
```

Skills: `temenos-new-app`, `temenos-feature`, `temenos-plugin`, `temenos-upgrade`, `temenos-debug`.
Placeholders in `AGENTS.app.md`: `appName`, `temenosVersion`, `database`, `auth`, `queue`, `cache`,
`mail`, `validation`.

Rules for every file here:
- Plain markdown, SKILL.md format (YAML `name` + `description`). No agent-specific tool names:
  say "run", "read", "ask the user".
- Point agents at the installed version (`node_modules/temenos` types, `llms.txt`), `tmn <command> --json`.
  Never rely on an agent's memory of Temenos JS.
- Prefer `tmn` commands over hand-editing generated wiring.
- Never publish, deploy, drop data or run destructive migrations without the user's confirmation.
- Examples use books, members, loans and fines.

`test/ai-kit.test.ts` keeps the kit honest: every `tmn` command and flag, `@temenosjs/*` package,
`temenos/...` import path and contract suite the kit names must exist, and the `tmn new` line of
the new-app skill is run. Change the API, change the kit, and that test tells you what you missed.
`llms.txt` and `llms-full.txt` sit next to this folder in the package: generated from `docs/guides` at build time by
`scripts/llms.ts` (the index, and every guide with its tested code inlined), so they describe the installed version.
`tmn ai install|update` (re)writes it: `AGENTS.md` only between its `temenos:begin`/`temenos:end` markers, the skills whole.
`tmn mcp` serves the same operations to MCP clients (`src/cli/mcp/`).
