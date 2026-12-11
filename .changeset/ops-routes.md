---
'temenos': minor
---

`createApp({ ops })`: `/health` and `/ready` routes (on) and a Prometheus `/metrics` route (off), each movable, disableable and protectable with a bearer token. A plugin's `health` now receives its context.
