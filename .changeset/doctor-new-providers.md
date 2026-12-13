---
'temenos': minor
---

`tmn doctor` has a `providers` check: it errors when the code calls `payments.*` with no payments plugin, and warns that `search.*` and realtime messages run in one process's memory without a provider. `tmn new` takes `--auth oauth|api-keys`, `--cache memcached` and `--mail smtp`, wired by the same code as `tmn add`, and points to `tmn add` for the other providers.
