---
"temenos": minor
---

`runWithContext(app, fn)` and `currentRequest()` are now public. `runWithContext` runs code from a script, a test or your own scheduler as work of the app: its plugins start if they have not, and `db`, `transaction()`, `cache`, `mail`, `emit`, `currentUser()` and `currentTenant()` work inside (options: `user`, `tenantId`, `requestId`). `currentRequest()` answers `{ id, ip }` of the current request (the client address follows `security.trustProxy`), or `null` outside one. `defineEnv` now reads `t.Boolean()` (`true`/`false`/`1`/`0`) and `t.Number()` from the environment's strings instead of refusing them.
