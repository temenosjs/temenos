# @temenosjs/api-keys

API key authentication for scripts and services. Only a SHA-256 hash of a key is stored.

```bash
tmn add api-keys    # adds the api_keys table and src/auth/api-keys.ts (createApiKey, revokeApiKey, findApiKey)
```

```ts
import { apiKeys } from '@temenosjs/api-keys'
import { findApiKey } from './auth/api-keys'

export const app = createApp().use(apiKeys({ find: findApiKey })).use(loanModule)
```

- Callers send `Authorization: Bearer tmn_…` or `X-API-Key: tmn_…`.
- `generateApiKey()` and `hashApiKey()` are exported for your own storage; `find(hash, { prefix })` answers `{ user, expiresAt?, id?, tenant?, scopes?, data? }` or `null`.
- Several prefixes: `apiKeys({ find, prefix: ['sk_live', 'sk_test'] })`; `find` is told which matched.
- Works beside Better Auth, OAuth or JWT: a request with a key is answered by this plugin, the rest by the others.
- `currentApiKey()`, `apiKeyOf(user)` and the `requireScope('loans:write')` guard read the key's tenant, scopes and data; a key with a `tenant` cannot act in another tenant (`403 TENANT_MISMATCH`).

See the [auth guide](https://temenosjs.github.io/temenos/guides/auth).
