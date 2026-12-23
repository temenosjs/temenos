---
"@temenosjs/devtools": minor
---

The env editor in `tmn dev` has a new page, in the look of the user and job dashboards (ADR-168): variables that stop the app come first, each one shows what its schema allows, a refused value shows the reason under its field, and several changes are saved together with one restart. Removing a value can be undone. There is a search, lists for `.env.local`, secrets and each plugin, light and dark themes, and a layout for narrow windows.
