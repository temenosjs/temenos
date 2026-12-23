# @temenosjs/better-auth

Adds sign-up, sign-in and sessions to your app with [Better Auth](https://www.better-auth.com). You configure Better Auth the way its own documentation says, with passwords, Google, passkeys or two-factor. This plugin serves its routes and makes the signed-in person the `user` of every route.

## Install

```bash
bunx temenos add better-auth
```

This adds both packages, writes `src/auth/auth.ts`, connects the plugin in `src/app.ts` and declares two variables in `src/config/env.ts`. Your app needs a database plugin first: Drizzle, Prisma or MongoDB. With Drizzle, the tables are in `src/auth/schema.ts`. A new app can start with it: `bunx temenos new library --auth better-auth`.

Then create the tables (for Prisma and MongoDB, see [Databases](#databases)):

```bash
bunx temenos db generate && bunx temenos db migrate
```

## Set it up

```bash
BETTER_AUTH_SECRET=...                  # openssl rand -base64 32
BETTER_AUTH_URL=http://localhost:3000   # in production, the address people use
```

`src/auth/auth.ts` is yours to change. What was written there, with Drizzle:

```ts
// Better Auth, configured the way its own documentation describes. app.ts hands it to Temenos JS.
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  emailAndPassword: { enabled: true },
  // the role every handler's `user` carries; a client can never set it (input: false)
  user: { additionalFields: { role: { type: 'string', defaultValue: 'member', input: false } } },
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  // lists Better Auth's sign-in, sign-up and session routes in the app's /docs. Adding Better Auth's
  // admin plugin? Give it the same default role: admin({ defaultRole: 'member' }) (its own default is 'user')
  plugins: [openAPI({ disableDefaultReference: true })],
})
```

`role` is a field of your own on the user. `input: false` keeps people from choosing it when they sign up.

### Databases

The command picks Better Auth's own adapter for the database plugin your app has:

| Database plugin | `database` in `auth.ts` | Where people are kept |
|---|---|---|
| `@temenosjs/drizzle` | `drizzleAdapter(db, { provider: 'pg', schema })` | tables in `src/auth/schema.ts` |
| `@temenosjs/prisma` | `prismaAdapter(db)` from `@temenosjs/better-auth/prisma` | models in `prisma/schema.prisma` |
| `@temenosjs/mongodb` | `mongodbAdapter(db)`, without its `client` option | collections Better Auth makes itself |

On Prisma 7 use Better Auth's own adapter: `prismaAdapter(db, { provider: 'postgresql', transaction: true })`.

The [Prisma and MongoDB guide](https://temenosjs.github.io/temenos/guides/better-auth-databases) has every step and the models.

## Usage

```ts
// src/app.ts
import { betterAuth } from '@temenosjs/better-auth'
import { createApp } from 'temenos'
import { auth } from './auth/auth'
import { loanRoutes } from './modules/loans/my-loans.routes'

export const app = createApp()
  .use(betterAuth(auth)) // BETTER_AUTH_SECRET, BETTER_AUTH_URL
  .use(loanRoutes)
```

Every route now needs a signed-in person, unless it says `public: true`. `role` asks for more:

```ts
// src/modules/loans/loans.routes.ts
export const loanRoutes = routes('/loans')
  .get('/', ({ user }) => loanService.listFor(user.id)) // signed in, or 401
  .get('/all', () => loanService.listAll(), { role: 'admin' }) // an admin, or 403
```

Outside a route, `currentUser()` gives the same person.

Try it. Better Auth's routes are under `/api/auth`:

```bash
curl -c cookies.txt -X POST http://localhost:3000/api/auth/sign-up/email \
  -H "origin: http://localhost:3000" -H "content-type: application/json" \
  -d '{ "email": "asha@example.com", "password": "a-long-password", "name": "Asha" }'

curl -b cookies.txt http://localhost:3000/loans      # 200, their own loans
curl -b cookies.txt http://localhost:3000/loans/all  # 403, not an admin
```

In a frontend, use Better Auth's own client (`better-auth/client`).

### Make someone an admin

```bash
bunx temenos better-auth admin asha@example.com             # someone who signed up
bunx temenos better-auth admin desk@example.com --create    # a new account; prints its password once
```

### Manage users in the browser

Switch on the [user dashboard](https://temenosjs.github.io/temenos/guides/user-dashboard) and open `/admin/users` as an admin:

```ts
export const app = createApp().use(betterAuth(auth, { dashboard: true }))
```

![The user dashboard](https://temenosjs.github.io/temenos/guides/user-dashboard/users-light.png)

## Options

`betterAuth(auth, options)` takes your Better Auth instance and:

| Option | Default | What it does |
|---|---|---|
| `prefix` | `/api/auth` | Where Better Auth's routes are. Give Better Auth the same path in `baseURL` or `basePath` |
| `rateLimit` | 10 a minute per address, 5 in 10 minutes per account | Limits sign-in, sign-up, password reset and codes. `false` leaves them on the app's own limit |
| `dashboard` | `false` | `true`, or an object with the dashboard's options |

```ts
betterAuth(auth, {
  rateLimit: {
    perAddress: { max: 20, per: '1m' }, // one address, all accounts
    perAccount: { max: 5, per: '15m' }, // one account, all addresses
  },
}),
```

## Environment variables

The plugin reads none of its own. These two belong to `src/auth/auth.ts`:

| Variable | What it is |
|---|---|
| `BETTER_AUTH_SECRET` | Signs the sessions. At least 32 characters. Changing it signs everyone out |
| `BETTER_AUTH_URL` | The address people use. Sign-ins from other addresses are refused |

## In production

- Set `BETTER_AUTH_URL` to the real `https://` address.
- Behind a load balancer set `TRUST_PROXY=1`, the number of proxies. Otherwise everyone shares the proxy's address and its limit.
- With several instances, keep Better Auth's own counts in the shared cache: `rateLimit: { customStorage: rateLimitStorage() }` in `auth.ts`, with `rateLimitStorage` from this package.

## When it fails

| What you see | Why | Fix |
|---|---|---|
| `401` on every route | The browser does not send the cookie | From another origin, allow it with `cors` and send `credentials: 'include'` |
| `403` with "Invalid origin" at sign-in | The page's address is not `BETTER_AUTH_URL` | Correct it, or list the address in Better Auth's `trustedOrigins` |
| `404` under `/api/auth` | `prefix` and Better Auth's own path differ | Make them the same |
| `429` at sign-in | Too many tries | Wait, or change `rateLimit` |
| New users have the role `user` | Better Auth's `admin()` plugin has its own default | `admin({ defaultRole: 'member' })` |

## Testing

`t.as('asha')` makes requests as a signed-in person, with no password and no session:

```ts
it('shows members their own loans', async () => {
  const t = testApp(app)
  expect((await t.client.loans.get()).status).toBe(401) // nobody signed in
  const mine = await t.as('asha').loans.get() // as this member, with no password
  expect(mine.data?.[0]?.memberId).toBe('asha')
  expect((await t.as('asha').loans.all.get()).status).toBe(403)
  await t.stop()
})
```

To test the real login, use `testApp(app, { auth: 'real' })`: see [testing](https://temenosjs.github.io/temenos/guides/testing).

See the [authentication guide](https://temenosjs.github.io/temenos/guides/auth#better-auth).
