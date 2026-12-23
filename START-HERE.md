# Temenos JS starter pack

1. Unzip this folder where you want the framework repo, then `cd temenos && git init`.
2. Make sure Bun (1.2 or newer) and Docker are installed.
3. Open the folder in Claude Code (`claude`) — or Codex, Cursor or any agent that reads AGENTS.md.
4. Say:

   > /next

The first task in PROGRESS.md is the repo setup, so `/next` starts there and then works through
Phase 0 one task at a time. Keep typing `/next`.

Slash commands (in `.claude/commands/`):
- `/next` — do the next task end to end
- `/status` — where things stand · `/check` — run all quality gates
- `/phase-review` — check a phase's exit criteria before moving on
- `/spike <topic>` · `/adr <topic>` · `/versions`
- `/docs [scope]` · `/sync-kit` · `/release [next|latest]` (asks before publishing)

In Codex or other agents, just say "next", "status", etc.; AGENTS.md tells them which file to follow.

What's inside:
- AGENTS.md / CLAUDE.md — instructions every agent reads first
- design/DESIGN.md — the full design (source of truth)
- design/PROGRESS.md — all phases as checklists; design/DECISIONS.md — decision log
- .claude/skills/ — temenos-build (with the AI kit draft), temenos-docs, temenos-release
- .claude/commands/ — the slash commands

You can delete this file once the repo is set up.
