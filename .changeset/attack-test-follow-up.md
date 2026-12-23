---
'temenos': patch
---

Hardening after the attack test (ADR-198).

- **`tmn ai update` asks before it installs a skill from a package outside `@temenosjs/` for the first time** (`--yes` where there is no terminal). Until then the skill is listed in `skipped`.
- `tmn new system` writes `.env` readable by its owner only.
- `tmn gen infra --target compose`: services drop every Linux capability and set `no-new-privileges`.
