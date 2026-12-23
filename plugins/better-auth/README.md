# @temenosjs/better-auth

Better Auth for Temenos: serves its handler and makes its session the app's logged-in `user`.

```bash
bun add @temenosjs/better-auth better-auth
```

```ts
// src/auth/auth.ts
import { betterAuth as createAuth } from 'better-auth'
export const auth = createAuth({ database: pool, emailAndPassword: { enabled: true } })

// src/app.ts
import { betterAuth } from '@temenosjs/better-auth'
export const app = createApp().use(betterAuth(auth)).use(memberRoutes)
```

Both packages export `betterAuth`, so alias one of them on import.

- Serves Better Auth's routes under `/api/auth` — pass `{ prefix }` to move them, and keep it in
  step with Better Auth's own `baseURL` path.
- The session becomes `user` in every non-public handler, and `currentUser()` everywhere else.
- Roles come from the user object, so Better Auth's admin plugin works with no extra wiring.
- Reports `cookieBased: true`, which is what turns the CSRF checks on.
- With Better Auth's `openAPI()` plugin on, its routes appear in the app's `/docs` under the `Auth`
  tag, with their request bodies and responses:

  ```ts
  import { openAPI } from 'better-auth/plugins'
  export const auth = createAuth({ /* ... */ plugins: [openAPI({ disableDefaultReference: true })] })
  ```

## Databases

It takes any Better Auth instance. An app with `@temenosjs/drizzle` gets everything from
`tmn add better-auth`. With `@temenosjs/prisma` or `@temenosjs/mongodb`, use Better Auth's own adapter:

```ts
import { prismaAdapter } from 'better-auth/adapters/prisma'
database: prismaAdapter(db, { provider: 'postgresql', transaction: true })

import { mongodbAdapter } from 'better-auth/adapters/mongodb'
database: mongodbAdapter(db) // without its `client` option
```

The [Prisma and MongoDB guide](https://temenosjs.github.io/temenos/guides/better-auth-databases) has the
models and every step.

## User dashboard

A page for managing users, served by your own app and built from your Better Auth config:

```ts
export const app = createApp().use(betterAuth(auth, { dashboard: true }))
```

```bash
bunx tmn better-auth admin you@example.com --create   # your admin account; prints its password once
bunx tmn dev                                          # then open http://localhost:3000/admin/users
```

![The user dashboard](https://temenosjs.github.io/temenos/guides/user-dashboard/users-light.png)

It is off unless you switch it on, and only administrators get in. The
[user dashboard guide](https://temenosjs.github.io/temenos/guides/user-dashboard) has the options, the
access rules and what to set in production.

See the [authentication guide](https://temenosjs.github.io/temenos/guides/auth).
