# @temenosjs/api-keys

API key authentication for scripts and services. Only a SHA-256 hash of a key is stored.

## Install

```bash
tmn add api-keys     # adds the api_keys table and src/auth/api-keys.ts
tmn db generate && tmn db migrate
```

## Usage

```ts
import { apiKeys } from '@temenosjs/api-keys'
import { findApiKey } from './auth/api-keys'

export const app = createApp()
  .use(apiKeys({ find: findApiKey }))
  .use(loanModule)
```

`src/auth/api-keys.ts` is yours. Make a key, show it to its owner once, and revoke it when it is no
longer needed:

```ts
const { id, key } = await createApiKey({ userId: 'm-1', name: 'nightly report', role: 'member' })
await revokeApiKey(id) // refused from the next request
```

Callers send it in either header, and the key's owner is the logged-in `user`:

```bash
curl https://library.example/loans -H "Authorization: Bearer tmn_h7Qd..."
curl https://library.example/loans -H "X-API-Key: tmn_h7Qd..."
```

### Limit what a key may do

Return `scopes` from `find`, and ask for them with a guard:

```ts
import { requireScope } from '@temenosjs/api-keys'

export const loanRoutes = routes('/loans')
  .get('/', () => loanService.list(), { guard: requireScope('loans:read') })
  .post('/', ({ body }) => loanService.open(body), { guard: requireScope('loans:write'), body: NewLoan })
```

A key without the scope gets `403 MISSING_SCOPE`. People who signed in another way pass, and `role`
still applies to them.

### Test and live keys, and tenants

```ts
apiKeys({
  prefix: ['sk_live', 'sk_test'],
  find: async (hash, { prefix }) => {
    const row = await apiKeyService.findByHash(hash)
    if (!row || prefix !== `sk_${row.environment}`) return null
    return {
      user: { id: row.ownerId, role: row.role },
      id: row.id,
      tenant: row.branchId, // another tenant is 403 TENANT_MISMATCH
      scopes: row.scopes,
      expiresAt: row.expiresAt,
    }
  },
})
```

Make the keys with `generateApiKey('sk_live')`, which returns `{ key, hash }`. Store only `hash`.

### Beside another login

```ts
createApp().use(betterAuth(auth)).use(apiKeys({ find: findApiKey }))
```

A request with a key is answered by this plugin alone; all others go to Better Auth, OAuth or JWT.

## Options

| Option | Does | Default |
|---|---|---|
| `find(hash, { prefix })` | Finds a key by its hash; `null` refuses it (`401`) | required |
| `prefix` | What keys start with, one or a list | `'tmn'` |

`find` answers `{ user, expiresAt?, id?, tenant?, scopes?, data? }`.

| Function | Does |
|---|---|
| `generateApiKey(prefix?)` | A new key and its hash |
| `hashApiKey(key)` | The hash a key is stored by |
| `requireScope(...scopes)` | A guard that needs every scope on the caller's key |
| `currentApiKey()` | The key of this request: `{ prefix, id, tenant, scopes, data }`, or `null` |
| `apiKeyOf(user)` | The same from a user, for a guard |

The guide also covers a settings page where members manage their own keys, a budget for each key,
caching the lookup, and tests.

See the [API keys guide](https://temenosjs.github.io/temenos/guides/api-keys).
