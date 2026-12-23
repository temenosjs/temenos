# Authentication

Temenos JS does not implement authentication. It defines one contract, and a plugin provides it —
Better Auth, JWT, OAuth sign-in, API keys, or something of your own. Everything else (`user` in handlers, `role`,
`resource()`'s `access`, `currentUser()`) reads from that one place.

**Every route requires a logged-in user unless it says `public`.** That is the default, and it is
why forgetting a guard cannot quietly expose a route.

## Which plugin

| You want | Use | The caller sends |
|---|---|---|
| People to sign up and sign in: passwords, passkeys, two-factor, social login | [Better Auth](#better-auth) | a cookie |
| Only "Sign in with Google" or GitHub | [`oauth`](/guides/oauth) | a cookie |
| A mobile app, an identity provider, or a login shared by several apps | [`jwt`](/guides/jwt) | a bearer token |
| Programs to call your API | [`api-keys`](/guides/api-keys) | a key |

You can install [more than one](#several-ways-to-sign-in), such as Better Auth for people and API keys
for their scripts.

## Say what a user is

```ts include=snippets/auth/auth.ts#augment
```

Do this once, in your own `src/auth/`. `user` in every handler, `currentUser()`, the `role` option
and `resource()`'s `access` all follow it — a role you did not declare is a type error, not a
runtime surprise.

## The `Auth` contract

| Member | Does |
|---|---|
| `getSession(request)` | `{ user, session?, expiresAt? }` when someone is logged in, `null` otherwise. `expiresAt` (a `Date` or milliseconds) is when the login ends, if the provider knows: a WebSocket or stream opened with it is closed then |
| `roles(user)` | Optional. Only when roles do not live on the user object |
| `cookieBased` | `true` when the session is a cookie, which turns on the CSRF checks |

`session` is the provider's own object; Temenos JS does not read it. It is there so a provider can
return its natural shape without casting.

**Roles:** without `roles()`, Temenos JS reads the user's own `role` (a string) or `roles` (a list).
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
tmn better-auth admin librarian@example.com            # someone who signed up
tmn better-auth admin librarian@example.com --create   # a new account; prints its password once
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
hands it the address Temenos JS works out, never the `X-Forwarded-For` a client wrote: behind a load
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
verification mail, changing the email address, two-factor and one-time codes) get tighter budgets
than the rest of the app: 10 a minute per address and 5 per 10 minutes per account, whatever
address the attempts come from. They use the app's rate limiting, so with `@temenosjs/redis` they
hold across instances, and they follow `trustProxy`.

The account is the field Better Auth itself reads on that route: `username` on
`/sign-in/username`, `phoneNumber` on the phone routes, `email` on the others, from a JSON or a
form body. A request to such a route whose account cannot be read is not left out: all of them
share one account budget per route. Routes that name no account in the body (they work on the
session or a token, such as `/change-password`) are counted per address only.

```ts
betterAuth(auth, {
  rateLimit: { perAddress: { max: 20, per: '1m' }, perAccount: { max: 5, per: '15m' } },
})
```

`rateLimit: false` leaves those routes on the app budget. See [rate limiting](/guides/rate-limiting).

## JWT

A caller sends a signed token, and its claims become the user. For mobile apps, for identity
providers such as Auth0, Clerk and Supabase, and for one app that signs people in for others.

```ts include=snippets/jwt/jwt.ts#app
```

`sub` is the id and a `role` claim is the role. The plugin mounts no login route: an app that runs its
own login writes one and calls `sign()`:

```ts include=snippets/jwt/jwt.ts#login
```

**[JWT guide](/guides/jwt):** a complete login with refresh tokens, identity providers, key pairs,
changing keys, tests and every option.

## Sign in with Google or GitHub

For apps that want social login and nothing else: no password, no Better Auth, no table in the plugin.
The session is a signed cookie.

```ts include=snippets/oauth/app.ts#app
```

Link people to `/auth/google/login` or `/auth/github/login`. `onLogin` turns the account into your
user, or refuses it with `null`.

**[Google and GitHub guide](/guides/oauth):** getting the credentials, a members table, linking
accounts, a frontend on another address, production, other providers and every option.

## API keys

For scripts, partners and other programs. A caller sends `Authorization: Bearer tmn_…` or
`X-API-Key: tmn_…`; only a hash of the key is stored.

```bash
tmn add api-keys            # writes the table and three helpers into src/auth/
```

```ts
import { apiKeys } from '@temenosjs/api-keys'
import { findApiKey } from './auth/api-keys'

app.use(apiKeys({ find: findApiKey }))
```

**[API keys guide](/guides/api-keys):** letting people manage their own keys, scopes, test and live
keys, tenants, a budget for each key, replacing keys and every option.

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
  session cookie or another provider's bearer token comes with it. A bearer key is read before
  `X-API-Key`; the two are never combined.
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
| `403 TENANT_MISMATCH` | The API key belongs to another workspace than the path's | Use a key of that workspace |
| `401` with a valid cookie and an API key | The key decides alone when one is sent | Drop the key header, or send a valid key |

## Related

- [JWT bearer tokens](/guides/jwt)
- [Sign in with Google or GitHub](/guides/oauth)
- [API keys](/guides/api-keys)
- [User dashboard](/guides/user-dashboard)
- [Authorization](/guides/authorization)
- [Request context](/guides/request-context) (`currentUser()`)
