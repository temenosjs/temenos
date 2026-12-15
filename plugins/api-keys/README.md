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
- `generateApiKey()` and `hashApiKey()` are exported for your own storage; `find(hash)` answers `{ user, expiresAt? }` or `null`.

See the [auth guide](https://temenosjs.github.io/temenos/guides/auth).
