# Temenos AI kit (seed)

This folder is the **first draft** of the AI kit that Temenos ships to its users (DESIGN §22).
At repo setup it is copied to `packages/temenos/ai/`. In Phase 7 every file is updated to the
real, released API — the code samples here follow the design and may change.

The skill files here are named `SKILL.template.md` so they aren't mistaken for skills of this
build skill. **Rename each to `SKILL.md`** when copying into `packages/temenos/ai/skills/`.

Installed into user projects by `tmn new` / `tmn ai install`:

```
AGENTS.md                          ← from AGENTS.app.md (filled in by tmn new)
CLAUDE.md                          ← "@AGENTS.md"
.agents/skills/
  temenos-new-app/SKILL.md
  temenos-feature/SKILL.md
  temenos-plugin/SKILL.md
  temenos-upgrade/SKILL.md
  temenos-debug/SKILL.md
.claude/skills → .agents/skills    (symlink; copy on Windows)
```

Design rules for every file here:
- Plain markdown in the SKILL.md format (YAML frontmatter `name` + `description`), so agents
  with skill support load them and every other agent can read them via `AGENTS.md`.
- No agent-specific tool names. Say "run", "read", "ask the user" — not a particular tool.
- Always point agents at the installed version: `node_modules/temenos/llms.txt` and the `.d.ts`
  files, and `tmn <command> --json`. Never rely on the agent's memory of Temenos.
- Prefer `tmn` commands (or the `tmn mcp` tools) over hand-editing generated wiring.
- Never publish, deploy, drop data or run destructive migrations without the user's confirmation.
