# Authentication

Temenos does not implement authentication. It defines one contract, and a plugin provides it —
Better Auth, JWT, OAuth sign-in, API keys, or something of your own. Everything else (`user` in handlers, `role`,
`resource()`'s `access`, `currentUser()`) reads from that one place.

**Every route requires a logged-in user unless it says `public`.** That is the default, and it is
why forgetting a guard cannot quietly expose a route.

## Say what a user is

```ts include=snippets/auth/auth.ts#augment
```

Do this once, in your own `src/auth/`. `user` in every handler, `currentUser()`, the `role` option
and `resource()`'s `access` all follow it — a role you did not declare is a type error, not a
runtime surprise.

## The `Auth` contract

| Member | Does |
|---|---|
| `getSession(request)` | `{ user, session? }` when someone is logged in, `null` otherwise |
| `roles(user)` | Optional. Only when roles do not live on the user object |
| `cookieBased` | `true` when the session is a cookie, which turns on the CSRF checks |

`session` is the provider's own object; Temenos does not read it. It is there so a provider can
return its natural shape without casting.

**Roles:** without `roles()`, Temenos reads the user's own `role` (a string) or `roles` (a list).
Implement `roles()` only when they live somewhere else — a join table, a token claim.

## Writing a provider

```ts include=snippets/auth/auth.ts#provider
```

A provider serves its own routes — a login handler, `/api/auth/*` — through its plugin's `routes`
field, **not** through the contract. That field runs when the plugin is added; a contract method
could not, because a provider registers on the first request, by which time the routes are already
compiled.

## Using it

```ts include=snippets/auth/auth.ts#use
```

| Where | `user` is |
|---|---|
| A normal route | the logged-in user, typed; the request is `401` without one |
| A `public` route | `undefined` — use `currentUser()` for the optional user |
| A service, job or script | `currentUser()`, which is `null` when nobody is logged in |

Ownership is a plain check in the service — `if (loan.memberId !== user.id) throw new
ForbiddenException()` — or `access: { update: { owner: 'memberId' } }` on a `resource()`.

## Better Auth

```bash
bun add @temenosjs/better-auth better-auth
```

```ts
// src/auth/auth.ts — configure Better Auth the way its own docs describe
import { betterAuth as createAuth } from 'better-auth'
export const auth = createAuth({ database: pool, emailAndPassword: { enabled: true } })

// src/app.ts
import { betterAuth } from '@temenosjs/better-auth'
export const app = createApp().use(betterAuth(auth)).use(memberRoutes)
```

Both packages export something called `betterAuth`, so import one of them under another name —
the usual choice is to keep `betterAuth` for the plugin and alias Better Auth's own.

It serves Better Auth's routes under `/api/auth` (pass `{ prefix }` to move them; it must match
Better Auth's `baseURL` path), and its session becomes the logged-in `user`. Roles come from the
user object. An app made by `tmn new --auth better-auth` has a `role` column on `user` (default
`member`) and declares it in Better Auth's `user.additionalFields` with `input: false`, so a client
cannot choose its own role. Make someone an admin with the command:

```bash
bunx tmn better-auth admin librarian@example.com            # someone who signed up
bunx tmn better-auth admin librarian@example.com --create   # a new account; prints its password once
```

To manage users in the browser, switch on the [user dashboard](/guides/user-dashboard) with
`betterAuth(auth, { dashboard: true })` and open `/admin/users`.

Better Auth's admin plugin uses the same `role` field, but its own default role is `user`. Give it
the app's default, or new users get a role your `AuthUser` does not declare:

```ts
import { admin } from 'better-auth/plugins'

export const auth = createAuth({
  // ...
  plugins: [admin({ defaultRole: 'member' })],
})
```

### With Prisma or MongoDB

The plugin takes any Better Auth instance, so it works with Better Auth's adapters for Prisma and
MongoDB too: [Better Auth with Prisma or MongoDB](/guides/better-auth-databases) has the setup.

### Sign-in limits and client addresses

Better Auth limits sign-in, sign-up and its other sensitive routes by client address. The plugin
hands it the address Temenos works out, never the `X-Forwarded-For` a client wrote: behind a load
balancer set `TRUST_PROXY=1` (the number of proxies in front of the app), or every client shares the
proxy's address and its budget. The same address is what Better Auth stores on a session.

Better Auth counts in each process's memory. With more than one instance, keep the counts in the
app's cache (Redis, Memcached) so a client cannot multiply its budget by the number of instances:

```ts
// src/auth/auth.ts
import { betterAuth as createAuth } from 'better-auth'
import { rateLimitStorage } from '@temenosjs/better-auth'

export const auth = createAuth({
  // ...
  rateLimit: { customStorage: rateLimitStorage() },
})
```

If the cache is down, counting goes on in the process's memory.

### Better Auth's routes in `/docs`

Turn on Better Auth's `openAPI()` plugin and its routes (sign-up, sign-in, session, and those of any
other Better Auth plugin) appear in the app's API reference next to your own, with their request
bodies and responses, grouped under `Auth` (`Auth: Admin` and so on for its plugins). An app made by
`tmn new --auth better-auth` has it on.

```ts
// src/auth/auth.ts
import { betterAuth as createAuth } from 'better-auth'
import { openAPI } from 'better-auth/plugins'

export const auth = createAuth({
  // ...
  plugins: [openAPI({ disableDefaultReference: true })],
})
```

`disableDefaultReference` turns off Better Auth's own reference page (`/api/auth/reference`), since
`/docs` already shows its routes. Better Auth still answers `GET /api/auth/open-api/generate-schema`
with its own document. Without `openAPI()`, `/docs` lists none of Better Auth's routes.

### Login limits

The routes where passwords are guessed and mail is sent (sign-in, sign-up, password reset,
verification mail, two-factor and one-time codes) get tighter budgets than the rest of the app:
10 a minute per address and 5 per 10 minutes per account (the `email`, `username` or
`phoneNumber` in the body), whatever address the attempts come from. They use the app's rate
limiting, so with `@temenosjs/redis` they hold across instances, and they follow `trustProxy`.

```ts
betterAuth(auth, {
  rateLimit: { perAddress: { max: 20, per: '1m' }, perAccount: { max: 5, per: '15m' } },
})
```

`rateLimit: false` leaves those routes on the app budget. See [rate limiting](/guides/rate-limiting).

## JWT

```bash
bun add @temenosjs/jwt
```

```ts include=snippets/jwt/jwt.ts#app
```

A bearer token is verified and its claims become the user: `sub` is the id, and every other claim
rides along — so a `role` claim is the role Temenos checks, with no extra wiring. A token that is
forged, expired or unreadable is simply **nobody**: the request is `401`, never a `500`. So is a
token without a `sub` (a machine token of the same issuer), unless your own `user` option maps it.
A `secret` shorter than 32 bytes logs a warning: anyone holding one token can guess a short one
offline and then sign any user. Generate one with `openssl rand -base64 32`.

Use `secret` for tokens the app signs itself, or `jwks` for an identity provider that signs with a
key pair — then key rotation is handled for you. `issuer` and `audience` are checked when given.

The plugin mounts nothing: a JWT provider has no routes of its own. An app that runs its own login
writes the route and calls `sign()`:

```ts include=snippets/jwt/jwt.ts#login
```

Bearer tokens are not sent by a browser on its own, so this provider reports `cookieBased: false`
and the CSRF checks stay off.

## Sign in with Google or GitHub

```bash
bun add @temenosjs/oauth      # or: tmn add oauth
```

```ts
import { github, google, oauth } from '@temenosjs/oauth'

app.use(
  oauth({
    providers: [google(), github()],
    // find or create your own member for this person; return null to refuse them (403)
    onLogin: async (profile) => {
      const member = await memberService.findOrCreate(profile.provider, profile.id, profile.email)
      return { id: member.id, role: member.role }
    },
  }),
)
```

For apps that want social login and nothing else: no password, no Better Auth, no user table in the
plugin. It serves `GET /auth/google/login`, `GET /auth/github/login` (link people to these; add
`?redirect=/loans` to send them back to a page of your site), the matching `/callback` routes, and
`POST /auth/logout`. Register `<your base URL>/auth/<provider>/callback` with the provider.

- **Your user, your table.** `onLogin` receives the provider's `profile` (`provider`, `id`, `email`,
  `emailVerified`, `name`, `avatar`) and returns the user. Key your members on `provider` + `id`,
  never on the email alone: only trust an email when `emailVerified` is `true`.
- **The session is a signed cookie** (`SESSION_SECRET`, 32 characters or more): HMAC-signed,
  `HttpOnly`, `SameSite=Lax`, `Secure` on an `https` base URL, 7 days by default (`sessionTtl`).
  It holds the user you returned, so keep that small. It cannot be revoked before it expires; to
  sign everyone out, change the secret. Because it is a cookie, the CSRF checks apply.
- Credentials: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
  (or `google({ clientId, clientSecret })`). The base URL is `baseUrl`, else `APP_URL`, else the
  address of the request: set it when the app runs behind a proxy.
- Google uses OpenID Connect (`openid email profile`); GitHub uses PKCE and the primary verified
  address from `/user/emails`. A login the person cancels is `401 OAUTH_DENIED`; a state that does not
  match is `400 OAUTH_STATE_INVALID`; a failed code exchange is `401 OAUTH_EXCHANGE_FAILED`.
- No access or refresh tokens are kept: the plugin signs people in, it does not call the provider for you.

## API keys

```bash
tmn add api-keys            # writes the table and three helpers into src/auth/
```

```ts
import { apiKeys } from '@temenosjs/api-keys'
import { findApiKey } from './auth/api-keys'

app.use(apiKeys({ find: findApiKey }))
```

For scripts and other services. A caller sends `Authorization: Bearer tmn_…` or `X-API-Key: tmn_…`;
the key is hashed and looked up, and the record's user is the logged-in user, so `role` routes work.
`tmn add api-keys` adds an `api_keys` table (Postgres, MySQL or SQLite, to match your Drizzle setup)
and `src/auth/api-keys.ts`, which you own:

```ts
const { id, key } = await createApiKey({ userId: 'svc-reports', name: 'nightly report', role: 'member' })
// show `key` to the person once: only its SHA-256 hash is stored, so it cannot be read back
await revokeApiKey(id) // refused from the next request
```

An unknown, revoked or expired key is `401`, and a key that does not start with the prefix (`tmn_`, or
`apiKeys({ prefix })`) is refused without a database read. A lookup that fails logs nobody in. Keys
are not cookies, so the CSRF checks stay off. There is one lookup per request: put a short cache in
front of `findApiKey` if that matters for you.

### Test and live keys, workspaces, scopes

```ts
app.use(
  apiKeys({
    prefix: ['sk_live', 'sk_test'],
    // told which prefix matched, so test and live keys can be told apart
    find: async (hash, { prefix }) => {
      const row = await apiKeyService.findByHash(hash)
      if (!row || row.environment !== (prefix === 'sk_live' ? 'live' : 'test')) return null
      return {
        user: { id: row.ownerId, role: row.role },
        id: row.id,
        tenant: row.workspaceId, // the request works for it; another workspace is 403
        scopes: row.scopes, // ['loans:read', 'loans:write']
        data: { environment: row.environment },
      }
    },
  }),
)
```

- **The key reaches the request.** `currentApiKey()` in a handler and `apiKeyOf(user)` in a guard give
  `{ prefix, id, tenant, scopes, data }`, or `null` for a user who signed in another way. Type `data`
  with `apiKeys<{ environment: 'test' | 'live' }>({ … })` and `currentApiKey<…>()`.
- **Scopes.** `guard: requireScope('loans:write')` refuses a key without every listed scope with
  `403 MISSING_SCOPE`. Scopes limit keys: a person signed in through the browser passes, and `role`
  still applies to them. The key's limits travel with the user: through a gateway and on every
  `service()` call, the next service's `requireScope()` sees the same key.
- **Tenant.** A key with a `tenant` makes that the request's tenant (`currentTenant()`). With
  `createApp({ tenant: tenantFromPath('/v1/workspaces') })`, a request for another workspace is
  `403 TENANT_MISMATCH` before any guard or handler runs.
- The longest prefix wins, so `sk_test_…` matches `sk_test`, not `sk`. Keys are made with
  `generateApiKey('sk_live')`.

## Several ways to sign in

An app may install more than one Auth provider: people sign in through Better Auth (or OAuth) in the
browser, scripts call with API keys, and the same routes, `role`, `guard` and `currentUser()` serve both.

```ts
export const app = createApp({ tenant: tenantFromPath('/v1/workspaces') })
  .use(betterAuth(auth))
  .use(apiKeys({ find: findApiKey, prefix: ['sk_live', 'sk_test'] }))
  .use(loanRoutes)
```

- A request with an API key (`Authorization: Bearer sk_…` with one of the prefixes, or any `X-API-Key`)
  is answered by `@temenosjs/api-keys` alone. An unknown or revoked key is `401`, even when a valid
  session cookie comes with it.
- Every other request goes to the providers that do not claim a credential (Better Auth, OAuth, JWT),
  in the order you added them; the first that finds a session wins.
- Roles come from the provider that found the user. The CSRF checks apply to cookie logins, not to a
  request an API key answers.
- `tmn add` adds a second auth plugin beside the first.

A provider of your own joins in the same way; give it `claims(request)` when it has a credential of its
own to recognise.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Every route is `401` | No `Auth` provider installed | Add an auth plugin in `app.ts` |
| `403` for a user who has the role | The role is not on the user object | Implement `roles(user)` on the provider |
| A role string is a type error | It is not in your `AuthUser` | Add it to the augmentation |
| `user` is `undefined` in a handler | The route is `public` | Use `currentUser()` |
| Better Auth's routes 404 | Its `baseURL` path and the plugin's `prefix` differ | Make them match |
| Every JWT request is `401` | The token is expired, forged, or signed with another secret | A rejected token is nobody by design; check `secret`/`jwks`, `issuer` and `audience` |
| A valid-looking token is 401 | Tokens are checked strictly: `HS256` for your own secret (a key pair's algorithms for `jwks`; never `none`), and an `exp` claim is required | Issue tokens with an expiry (`sign()` always does) |
| `oauth(): google needs GOOGLE_CLIENT_ID…` | A provider has no credentials | Set both variables, or pass `clientId` and `clientSecret` |
| Google says `redirect_uri_mismatch` | The callback is not registered, or the base URL differs | Register `<base URL>/auth/google/callback`; set `baseUrl` or `APP_URL` behind a proxy |
| `jwt() needs a secret or a jwks url` | Neither was given | `secret` for your own tokens, `jwks` for an identity provider |
| `403 TENANT_MISMATCH` | The API key belongs to another workspace than the path's | Use a key of that workspace |
| `401` with a valid cookie and an API key | The key decides alone when one is sent | Drop the key header, or send a valid key |

## Related

- Request context (`currentUser()`)
- Routes (`public`, `role`)
- `resource()` (`access`)
