---
"temenos": patch
"@temenosjs/gateway": patch
"@temenosjs/oauth": patch
"@temenosjs/jwt": patch
"@temenosjs/api-keys": patch
---

Security fixes from a review of auth, tenants and the gateway (ADR-145):

- An API key's scopes now hold behind a gateway and across `service()` calls. Before, the next service saw the user without the key, so `requireScope()` there let a key with fewer scopes through. The service token now carries the key's prefix, id, tenant, scopes and `data`, and `currentApiKey()` answers in the next service too.
- `@temenosjs/oauth`: the `redirect` of a login link could leave the site through a tab, newline or backslash (`/%09/evil.example`), since a browser drops those from a URL. Such targets now land on `/`.
- `@temenosjs/gateway` (`auth: 'verify'`) no longer passes the `x-api-key` header on, and builds the outgoing request from its parts, so no credential header can reach the services.
- A service answers `404` to calls through a gateway on its health, readiness and metrics routes, whatever their configured path (the gateway only knew the default paths).
- `@temenosjs/jwt`: a token without a `sub` logs nobody in (it was a user with id `''`); a `secret` shorter than 32 bytes logs a warning.
- `@temenosjs/api-keys`: a record whose user has no id logs nobody in.
- Idempotency keys are kept per user and tenant, so the same person in two workspaces never gets the other's stored answer.
