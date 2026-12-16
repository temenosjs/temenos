---
"temenos": minor
---

Microservices CLI (ADR-106). `tmn new system <folder>` creates a workspace for several services. `tmn gen service <name>` adds a service app in `services/<name>` (the questions of `tmn new`, its package exporting its source, `createApp({ service: { name } })`, its port in `temenos.workspace.ts`). `tmn dev --all` (or `tmn dev <service...>`) runs every service with hot reload in one prefixed log, with `--grep` to follow one request id. `tmn doctor --system` checks that no service imports another's tables, that every `service()` call names a known service, and lists the internal routes.
