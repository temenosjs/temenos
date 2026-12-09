---
description: Write or update docs for recent work
argument-hint: "[feature or phase; default: everything since the last docs update]"
---
Use the temenos-docs skill (.claude/skills/temenos-docs/SKILL.md). Scope: $ARGUMENTS
(if empty: features added since the last docs commit). Update the affected pages using the templates and
style guide, keep every code sample as a tested snippet, regenerate llms.txt, run the docs checks, and
list the pages changed.
