---
'temenos': minor
---

Plugins can ship a `skills/` folder for AI agents. `tmn add` copies the skills of a new plugin into the project's `.agents/skills`, `tmn remove` deletes them, `tmn ai update` refreshes them, and `temenos.lock.json` records which package owns which skill. `tmn plugin check` validates a plugin's skills and `tmn new plugin` creates one.
