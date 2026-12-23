# API keys

`@temenosjs/api-keys` logs in programs: a customer's script, a partner's server, a nightly report. The
caller sends a key, the plugin looks up its hash with a function of yours, and the key's owner is the
logged-in user, so `user`, `role` and `currentUser()` work as they do for a person.

## Quick start

With `@temenosjs/drizzle` in the app:

```bash
tmn add api-keys
tmn db generate && tmn db migrate
```

This adds an `api_keys` table, the plugin in `src/app.ts`, and `src/auth/api-keys.ts` with three
functions that are yours to change:

| Function | Does |
|---|---|
| `createApiKey({ userId, name, role?, expiresAt? })` | Stores the hash and returns `{ id, key }` |
| `revokeApiKey(id)` | Refuses the key from the next request |
| `findApiKey(hash)` | What the plugin calls; also notes `lastUsedAt`, once a minute at most |

Make a key and show it to its owner. It cannot be read back later:

```ts
const { id, key } = await createApiKey({ userId: 'm-1', name: 'nightly report', role: 'member' })
```

Call the app with it, in either header:

```bash
curl http://localhost:3000/loans -H "Authorization: Bearer tmn_h7Qd..."
curl http://localhost:3000/loans -H "X-API-Key: tmn_h7Qd..."
```

A key that is unknown, revoked or expired is a `401`.

## Let people manage their own keys

The rest of this guide builds what a "Developers" settings page needs: keys with a name, scopes and
an end date, which members make and revoke themselves.

**1. The table.** `start` is the beginning of the key, enough to recognise it in a list and useless to
log in with:

```ts include=snippets/api-keys/keys.ts#schema
```

This is SQLite; on Postgres use `pgTable`, `timestamp` and `jsonb`.

**2. The service.** `generateApiKey()` makes 32 random bytes and their hash:

```ts include=snippets/api-keys/keys.ts#service
```

If roles live in your members table, read the owner's there in `find`, so a key never keeps a role
its owner has lost.

**3. The routes.** The guard matters: without it, someone who finds a key could make themselves more:

```ts include=snippets/api-keys/keys.ts#manage
```

**4. The app.** Members sign in with a token here; Better Auth or OAuth work the same way:

```ts include=snippets/api-keys/keys.ts#app
```

The same code in one file, with its imports: [keys.ts](https://github.com/temenosjs/temenos/blob/main/docs/snippets/api-keys/keys.ts).

Making a key answers with it, once:

```json
{ "id": "0b6f…", "name": "nightly report", "key": "sk_live_h7Qd…" }
```

## Limit what a key may do

`requireScope()` is a guard. It refuses a key that does not have every scope you name:

```ts include=snippets/api-keys/keys.ts#scopes
```

```json
{ "statusCode": 403, "error": "Forbidden", "message": "This API key needs the scope loans:write",
  "code": "MISSING_SCOPE", "requestId": "k3j9x0a1" }
```

- **Scopes limit keys, not people.** Someone signed in with a cookie or a token passes, and `role` and
  your other guards still apply to them.
- **A route without `requireScope()` is open to every key.** Put the guard on the whole module, as in
  `routes('/loans', { guard: requireScope('loans:read') })`, so a new route is not forgotten.
- **The limits travel with the request**: behind a [gateway](/guides/microservices) and on every `service()`
  call, the next service's `requireScope()` sees the same key.
- `currentApiKey()` gives the key of the request, `{ prefix, id, tenant, scopes, data }`, or `null`
  for a person. `apiKeyOf(user)` is the same in a guard. Store its `id` when you need to know which
  key did something.

## Test keys, live keys and tenants

A key can belong to one tenant and one environment. Give several prefixes, and return `tenant` and
`data` from `find`:

```ts include=snippets/api-keys/tenants.ts#tenants
```

A key of the Kochi branch that asks for `/branches/pune/loans` is refused before any guard or handler
runs, with `403 TENANT_MISMATCH`. See [multi-tenancy](/guides/multi-tenancy).

Make such keys with `generateApiKey('sk_test')` and `generateApiKey('sk_live')`. A prefix of your own
is worth having even with one kind of key: secret scanners can find `sk_live_…` in a repository, and
so can you.

## A budget for each key

`by: 'apiKey'` counts requests per key, whatever addresses they come from:

```ts include=snippets/api-keys/keys.ts#limit
```

A customer's plan can decide `max`: see [budgets per plan](/guides/rate-limiting#several-limits-and-budgets-per-plan).

## Replace a key without downtime

A person can have several keys, so changing one needs no special support:

1. Make a new key with the same scopes.
2. Put it in the program that uses it.
3. Revoke the old one. If you keep a `lastUsedAt`, wait until it stops moving.

When a key has leaked, revoke first.

## Fewer database reads

There is one lookup for each request with a key, on a unique column. That is fast enough for most
apps. When it is not, keep the answer for a short time in the [cache](/guides/cache):

```ts include=snippets/api-keys/keys.ts#cache
```

Pass `findCached` as `find`, and in `revoke` call `forget(row.keyHash)`.

## Call it from another program

```ts include=snippets/api-keys/client.ts#client
```

A key belongs on a server. In a web page or a mobile app, anyone can read it.

## Test it

`t.request(path, { user })` logs in without a key, which is what most tests want. Keep the real check
with `auth: 'real'`:

```ts include=snippets/api-keys/keys.test.ts#test
```

## Options

| Option | Does | Default |
|---|---|---|
| `find(hash, { prefix })` | Finds a key by its SHA-256 hash; `null` refuses it | required |
| `prefix` | What keys start with, one or a list. The longest match wins | `'tmn'` |

`find` answers with:

| Field | Meaning |
|---|---|
| `user` | Who the key acts as: `id`, and `role` when you use roles |
| `expiresAt` | A `Date` or milliseconds, after which the key is refused. A value that cannot be read as a date counts as expired |
| `id` | The key's own id, for logs |
| `tenant` | The only tenant the key works for |
| `scopes` | What `requireScope()` checks. None means no scoped route |
| `data` | Anything else; type it with `apiKeys<…>()` and `currentApiKey<…>()` |

## Good to know

- Only the hash is stored. SHA-256 is enough here, unlike for passwords: a key is 256 random bits, so
  there is nothing to guess.
- A bearer token without one of your prefixes is not looked up. It is left for the other login plugins.
- A request with a key is answered by the key alone. A bad key is `401` even beside a valid cookie.
- When `find` throws, nobody is logged in: the answer is `401`, not `500`. If every key fails at once,
  look at the database.
- Keys are not cookies, so the [CSRF checks](/guides/security#csrf) do not apply.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `401` for a key you just made | The app has another `prefix` than `generateApiKey()` | Use the same in both |
| `401` for every key | `find` throws, or compares the key instead of its hash | Look up by the `hash` it is given |
| `403 MISSING_SCOPE` | The key lacks the scope | Make a key with it |
| `403 TENANT_MISMATCH` | The key belongs to another tenant than the path's | Use a key of that tenant |
| `prefix '…' may only have letters, digits, '_' and '-'` | A character that is not allowed | Change the prefix |
| A revoked key still works for a while | The lookup is cached | `forget()` its hash when revoking |

## Related

- [Authentication](/guides/auth#several-ways-to-sign-in)
- [Rate limiting](/guides/rate-limiting)
- [Multi-tenancy](/guides/multi-tenancy)
- [Outgoing webhooks](/guides/outgoing-webhooks)
- [API keys plugin page](/reference/plugins/api-keys)
