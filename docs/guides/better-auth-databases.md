# Better Auth with Prisma or MongoDB

[Better Auth](/guides/auth#better-auth) works with Prisma and MongoDB as it does with Drizzle: sign-up,
sign-in, sessions, roles, the [user dashboard](/guides/user-dashboard) and the
[audit log](/guides/audit-log). `@temenosjs/better-auth` takes the Better Auth instance you build, and
Better Auth has an adapter for each database.

| Your database plugin | Better Auth's `database` | Set it up with |
|---|---|---|
| `@temenosjs/drizzle` | `drizzleAdapter(db, ...)` | `tmn add better-auth` writes everything |
| `@temenosjs/prisma` | `prismaAdapter(db, ...)` | [the steps below](#prisma) |
| `@temenosjs/mongodb` | `mongodbAdapter(db)` | [the steps below](#mongodb) |

`tmn add better-auth` writes Drizzle tables, so in a Prisma or MongoDB app it stops with
`better-auth needs drizzle`. Do not add Drizzle for it: the steps here take its place.

## Prisma

You need an app with Prisma: `tmn new library-api --database none --auth none`, then `tmn add prisma`.

**1. Install** the plugin and Better Auth:

```bash
bun add @temenosjs/better-auth better-auth
```

**2. Add the two settings** to `src/config/env.ts`, and their values to `.env`:

```ts
export const env = defineEnv({
  // ...
  BETTER_AUTH_SECRET: t.String({ minLength: 32, secret: true }),
  BETTER_AUTH_URL: t.String({ default: 'http://localhost:3000' }),
})
```

```bash
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)" >> .env
```

**3. Add Better Auth's models** to `prisma/schema.prisma`:

```prisma include=snippets/better-auth-prisma/schema.prisma#models
```

**4. Create the tables** and build the client again:

```bash
bunx tmn db generate --name auth   # writes the migration: read it
bunx tmn db migrate
bunx prisma generate
```

**5. Build the Better Auth instance** in `src/auth/auth.ts`:

```ts include=snippets/better-auth-prisma/src/auth/auth.ts
```

Say in the same file [what a user is](/guides/auth#say-what-a-user-is), so `user` has these fields in
every handler:

```ts
declare module 'temenos' {
  interface AuthUser {
    email: string
    name: string
    role?: 'admin' | 'member'
  }
}
```

**6. Add it to the app**, after `prisma(db)`:

```ts include=snippets/better-auth-prisma/src/app.ts
```

`dashboard` serves the user dashboard at `/admin/users`; leave it out if you do not want it. To record what
administrators do there, add the [audit log table](/guides/audit-log#prisma-kysely-and-mongodb) and write
`prisma(db, { audit: 'audit_log' })`. Now [try it](#try-it).

### Tables of Better Auth's plugins

A Better Auth plugin that stores something needs its fields in `schema.prisma`. For `admin()`:

```prisma
model User {
  // ...
  banned     Boolean?  @default(false)
  banReason  String?   @map("ban_reason")
  banExpires DateTime? @map("ban_expires") @db.Timestamptz()
}

model Session {
  // ...
  impersonatedBy String? @map("impersonated_by")
}
```

For other plugins, let Better Auth's own command write the models your `auth.ts` needs into a separate
file, and copy over what is missing. Then repeat step 4.

```bash
bunx auth@latest generate --config src/auth/auth.ts --output auth-models.prisma
```

## MongoDB

You need an app with MongoDB: `tmn new library-api --database none --auth none`, then `tmn add mongodb`.

**1. Install** the plugin and Better Auth, and **2. add the two settings**, as in steps 1 and 2 for
[Prisma](#prisma).

**3. Build the Better Auth instance** in `src/auth/auth.ts`:

```ts include=snippets/better-auth-mongodb/src/auth/auth.ts
```

Add the `AuthUser` type from step 5 for [Prisma](#prisma) to the same file.

**4. Add it to the app**, after `mongodb(db)`:

```ts include=snippets/better-auth-mongodb/src/app.ts
```

There is nothing to migrate. Better Auth makes its collections (`user`, `session`, `account` and
`verification`) and their indexes, the unique one on `user.email` among them, when the app starts. Its
plugins need no schema change either.

For a record of what administrators do on the user dashboard, write `mongodb(db, { audit: 'audit_log' })`.

### Leave out `client`

Better Auth's documentation passes the `MongoClient` to the adapter as well:
`mongodbAdapter(db, { client })`. Do not do that in a Temenos app. Better Auth then opens transactions of
its own, which cannot join yours: a sign-up inside `transaction()` stays when the transaction is undone,
and the audit log can no longer be saved together with the change it describes.

Without `client`, everything Better Auth writes inside `transaction()` belongs to that transaction.
A sign-up request outside one writes the user first and the password after it.

### Ids

Better Auth stores ids as `ObjectId`. `user.id` in a handler is the same id as text. Store that text in
your own collections (`memberId: user.id`), or convert it when you look into Better Auth's:

```ts
import { ObjectId } from 'mongodb'

const member = await db.collection('user').findOne({ _id: new ObjectId(user.id) })
```

## Try it

Start the app with `bunx tmn dev`, then sign up and ask who you are. `/me` is the route in `app.ts` above:

```bash
curl -c cookies.txt http://localhost:3000/api/auth/sign-up/email \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"name":"Ann","email":"ann@example.com","password":"password1234"}'

curl -b cookies.txt http://localhost:3000/me
```

```json
{ "id": "5dtCtFz4yqszGPcUC9nNdGUlXwm7FXHA", "role": "member" }
```

With MongoDB the id looks like `6b2b2e2b57a0a33c58e9aeb5`. Without the cookie the answer is `401`.

Make yourself an administrator and open `http://localhost:3000/admin/users`:

```bash
bunx tmn better-auth admin you@example.com --create   # prints the password once
```

## Sign up and save your own data together

Better Auth uses the app's `db`, so a call to `auth.api` inside `transaction()` is saved or undone with
your own writes:

```ts
import { transaction } from 'temenos'

await transaction(async () => {
  const { user } = await auth.api.signUpEmail({ body: { name, email, password } })
  await db.libraryCard.create({ data: { memberId: user.id } }) // if this fails, there is no user either
})
```

With Prisma this needs `transaction()` to finish within Prisma's 5 seconds, like any other: see
[Prisma](/guides/database#prisma).

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `better-auth needs drizzle` from `tmn add` | The command writes Drizzle tables | Follow the steps on this page |
| Prisma: `Model user does not exist in the database`, or `Invalid db[model].create() invocation` naming a field | `schema.prisma` lacks it, or the client is older than the schema | Add it, then `tmn db migrate` and `bunx prisma generate` |
| MongoDB: `Transaction numbers are only allowed on a replica set member or mongos` | A single server without a replica set | Run `mongod --replSet rs0`, or use Atlas |
| MongoDB: a sign-up stays after `transaction()` failed | The adapter has the `client` option, or `@temenosjs/mongodb` is 1.3.0 or older | Remove `client`, and update the plugin |
| `Invalid origin` when signing in | `BETTER_AUTH_URL` is not the address in the browser | Set it to that address |

## Related

- [Authentication](/guides/auth): sign-in limits, `/docs`, several ways to sign in
- [User dashboard](/guides/user-dashboard)
- [Database](/guides/database): Prisma and MongoDB in a Temenos app
- [Audit log](/guides/audit-log)
