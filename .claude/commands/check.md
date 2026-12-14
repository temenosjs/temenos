---
description: Run every quality gate and report
---
Run the quality gates from .claude/skills/temenos-build/references/quality-gates.md
(typecheck, lint, tests incl. fixture e2e — start docker compose if needed — type tests, build, `bun run api:check`, pack check).
Report a table: gate · pass/fail · short reason. For failures, show the key error and propose a fix,
but don't change code unless I say so.
