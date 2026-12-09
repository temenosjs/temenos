---
description: Do the next unchecked task in design/PROGRESS.md, end to end
argument-hint: "[optional: task name or extra instructions]"
---
Use the temenos-build skill (.claude/skills/temenos-build/SKILL.md).

1. Read AGENTS.md, design/DESIGN.md, design/PROGRESS.md and design/DECISIONS.md.
2. Pick the next unchecked task in the current phase of PROGRESS.md (or the task named here: $ARGUMENTS).
   If the current phase's tasks are all checked, run the phase exit check instead (same as /phase-review).
3. Tell me in one line which task you're taking.
4. Follow the skill's task loop completely: verify assumptions against installed types/current docs,
   tests first, implement, prove it with a fixture, update docs/TSDoc (and the AI kit if usage changed),
   run all quality gates, add a changeset, tick the task in PROGRESS.md, record decisions, commit.
5. Stop and ask me if the task needs a public API change or a decision the design doesn't cover.
6. Finish with 2–3 lines: what was done, anything that deviated from the design, what /next will do.
