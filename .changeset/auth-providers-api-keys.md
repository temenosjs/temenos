---
"temenos": minor
"@temenosjs/api-keys": minor
---

Several ways to sign in, and richer API keys (ADR-131):

- An app may install more than one Auth provider, such as `betterAuth(auth)` for browsers and `apiKeys(...)` for scripts. A provider that claims a request (an API key) answers alone; the others are asked in the order they were added. Roles come from the provider that found the user, and the CSRF checks follow it. `tmn add` adds a second auth plugin beside the first.
- `AuthSession.tenant`: a credential that belongs to a tenant makes it the request's tenant, and a request for another tenant (`tenantFromPath`) is `403 TENANT_MISMATCH`.
- `@temenosjs/api-keys`: `prefix` takes a list (`['sk_live', 'sk_test']`) and `find(hash, { prefix })` is told which matched; a record may carry `id`, `tenant`, `scopes` and `data`, read with `currentApiKey()` or `apiKeyOf(user)`; `requireScope()` is a guard for scopes.
