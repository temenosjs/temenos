---
"temenos": minor
---

Microservices, first part (ADR-105). `temenos/workspace` adds `defineWorkspace()` for `temenos.workspace.ts`. `temenos/services` adds `service<App>(name)`, a typed client of another service of the system (timeout 3 s, retries, circuit breaker, bulkhead of 100, request id, trace and acting user forwarded; no answer is a typed `503`/`504` error, and `throw error` answers `503`/`502`), and `callerService()`. `createApp({ service: { name } })` (or `SERVICE_NAME`) names the app; calls carry an HS256 service token signed with `SERVICE_SECRET` (`SERVICE_SECRET_PREVIOUS` while rotating), and the token's user becomes the callee's `user`. `routes(prefix, { internal: true })` takes only calls with a valid service token and is hidden from the API reference. Apps that import `temenos/services` need `@elysiajs/eden`.
