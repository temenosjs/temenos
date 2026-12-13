# Authentication

Temenos does not implement authentication. It defines one contract, and a plugin provides it —
Better Auth, JWT, or something of your own. Everything else (`user` in handlers, `role`,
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
bun add @temenos/better-auth better-auth
```

```ts
// src/auth/auth.ts — configure Better Auth the way its own docs describe
import { betterAuth as createAuth } from 'better-auth'
export const auth = createAuth({ database: pool, emailAndPassword: { enabled: true } })

// src/app.ts
import { betterAuth } from '@temenos/better-auth'
export const app = createApp().use(betterAuth(auth)).use(memberRoutes)
```

Both packages export something called `betterAuth`, so import one of them under another name —
the usual choice is to keep `betterAuth` for the plugin and alias Better Auth's own.

It serves Better Auth's routes under `/api/auth` (pass `{ prefix }` to move them; it must match
Better Auth's `baseURL` path), and its session becomes the logged-in `user`. Roles come from the
user object, so Better Auth's admin plugin works with no extra wiring.

## JWT

```bash
bun add @temenos/jwt
```

```ts include=snippets/jwt/jwt.ts#app
```

A bearer token is verified and its claims become the user: `sub` is the id, and every other claim
rides along — so a `role` claim is the role Temenos checks, with no extra wiring. A token that is
forged, expired or unreadable is simply **nobody**: the request is `401`, never a `500`.

Use `secret` for tokens the app signs itself, or `jwks` for an identity provider that signs with a
key pair — then key rotation is handled for you. `issuer` and `audience` are checked when given.

The plugin mounts nothing: a JWT provider has no routes of its own. An app that runs its own login
writes the route and calls `sign()`:

```ts include=snippets/jwt/jwt.ts#login
```

Bearer tokens are not sent by a browser on its own, so this provider reports `cookieBased: false`
and the CSRF checks stay off.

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
| `jwt() needs a secret or a jwks url` | Neither was given | `secret` for your own tokens, `jwks` for an identity provider |

## Related

- Request context (`currentUser()`)
- Routes (`public`, `role`)
- `resource()` (`access`)
