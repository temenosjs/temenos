---
'temenos': minor
---

Add `definePlugin` (options, env, routes, jobs, health, `setup`/`onStart`/`onStop`, version check) and the service contracts `Mail`, `Sms`, `Storage`, `Cache`, `Queue`, `Auth`, `Database` and `ErrorTracker`. A provider registers with `ctx.provide`; `Auth` providers log users in and `ErrorTracker` providers receive unexpected errors.
