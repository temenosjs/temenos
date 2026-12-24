# Better Auth with Prisma or MongoDB

[Better Auth](/guides/auth#better-auth) works with Prisma and MongoDB as it does with Drizzle: sign-up,
sign-in, sessions, roles, the [user dashboard](/guides/user-dashboard) and the
[audit log](/guides/audit-log). `@temenosjs/better-auth` takes the Better Auth instance you build, with
the adapter of your database.

`tmn add better-auth` sets it up for the database your app has:

| Your database plugin | Better Auth's `database` | Where users are kept |
|---|---|---|
| `@temenosjs/drizzle` | `drizzleAdapter(db, ...)` | tables in `src/auth/schema.ts` |
| `@temenosjs/prisma` | `prismaAdapter(db)` | models in `prisma/schema.prisma` |
| `@temenosjs/mongodb` | `mongodbAdapter(db)` | collections Better Auth makes itself |

## Prisma

You need an app with Prisma: `tmn new library-api --database none --auth none`, then `tmn add prisma`.

**1. Add Better Auth:**

```bash
tmn add better-auth
```

It installs the packages, writes `src/auth/auth.ts`, adds the models to `prisma/schema.prisma` and the
settings to `src/config/env.ts`, and puts `betterAuth(auth)` in `src/app.ts` after `prisma(db, { pool })`.

**2. Set the secret** in `.env`:

```bash
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)" >> .env
```

`BETTER_AUTH_URL` is the address people use. It is `http://localhost:3000` unless you set it. Set it
to the public `https` address in production: left at localhost there, session cookies are sent
without `Secure` and the links in reset mails point at localhost. The app writes an error line at
start when that happens, and `tmn doctor` warns about a deployment that does not set it.

**3. Create the tables:**

```bash
tmn db generate --name auth   # writes the migration: read it
tmn db migrate
```

Now [try it](#try-it).

### What it wrote

`src/auth/auth.ts` holds the Better Auth instance. Change it the way Better Auth's documentation describes. The adapter is
ours: Better Auth's own works up to [Prisma 7](#prisma-7).

```ts include=snippets/better-auth-prisma/src/auth/auth.ts
```

The same file says [what a user is](/guides/auth#say-what-a-user-is), so `user` has these fields in every
handler:

```ts
declare module 'temenos' {
  interface AuthUser {
    email: string
    name: string
    role?: 'admin' | 'member'
  }
}
```

`src/app.ts`, here with the [user dashboard](/guides/user-dashboard) switched on and a route of its own:

```ts include=snippets/better-auth-prisma/src/app.ts
```

To record what administrators do on the dashboard, add the
[audit log table](/guides/audit-log#other-databases) and write
`prisma(db, { pool, audit: 'audit_log' })`.

The models in `prisma/schema.prisma`:

```prisma include=snippets/better-auth-prisma/schema.prisma#models
```

### When you already have a `User` model

Then the command leaves `schema.prisma` as it is and says so. Give your `User` the fields above, keep your
own beside them, and add the other three models. Better Auth's ids are text (`String @id`). For number ids or
other names, see Better Auth's `advanced.database.generateId` and `user.modelName`.

### Tables of Better Auth's plugins

A Better Auth plugin that stores something needs its fields in `schema.prisma`. For `admin()`:

```prisma
model User {
  // ...
  banned     Boolean?  @default(false)
  banReason  String?   @map("ban_reason")
  banExpires DateTime? @map("ban_expires")
}

model Session {
  // ...
  impersonatedBy String? @map("impersonated_by")
}
```

For other plugins, let Better Auth's own command write the models your `auth.ts` needs into a separate
file, and copy over what is missing. Then repeat step 3.

```bash
bunx --bun auth@latest generate --config src/auth/auth.ts --output auth-models.prisma
```

### Prisma 7

In an app on Prisma 7 `tmn add better-auth` writes what fits it: Better Auth's own adapter, and models for the
older schema language. Run `bunx prisma generate` after step 3.

```ts include=snippets/better-auth-prisma7/src/auth/auth.ts
```

```prisma include=snippets/better-auth-prisma7/schema.prisma#models
```

## MongoDB

You need an app with MongoDB: `tmn new library-api --database none --auth none`, then `tmn add mongodb`.

```bash
tmn add better-auth
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)" >> .env
```

It installs the packages, adds the settings to `src/config/env.ts`, puts `betterAuth(auth)` in `src/app.ts`
after `mongodb(db)` and writes `src/auth/auth.ts`:

```ts include=snippets/better-auth-mongodb/src/auth/auth.ts
```

`src/app.ts`, here with the [user dashboard](/guides/user-dashboard) switched on and a route of its own:

```ts include=snippets/better-auth-mongodb/src/app.ts
```

There is nothing to migrate. Better Auth makes its collections (`user`, `session`, `account` and
`verification`) and their indexes, the unique one on `user.email` among them, when the app starts. Its
plugins need no schema change either.

For a record of what administrators do on the user dashboard, write `mongodb(db, { audit: 'audit_log' })`.

### Leave out `client`

Better Auth's documentation passes the `MongoClient` to the adapter as well:
`mongodbAdapter(db, { client })`. Do not do that in a Temenos JS app. Better Auth then opens transactions of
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

Start the app with `tmn dev`, then sign up and ask who you are. `/me` is the route in `src/app.ts` above:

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
tmn better-auth admin you@example.com --create   # prints the password once
```

## Sign up and save your own data together

Better Auth uses the app's `db`, so a call to `auth.api` inside `transaction()` is saved or undone with
your own writes:

```ts
import { transaction } from 'temenos'

await transaction(async () => {
  const { user } = await auth.api.signUpEmail({ body: { name, email, password } })
  await db.orm.public.LibraryCard.create({ memberId: user.id }) // if this fails, there is no user either
})
```

On Prisma 7 this must finish within Prisma's 5 seconds, like any other `transaction()`: see
[Prisma 7](/guides/database#prisma-7).

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `better-auth needs drizzle` from `tmn add` | `temenos` is 1.14.0 or older: its command only knew Drizzle | Update `temenos` |
| `better-auth needs a database` from `tmn add` | The app has none, or it uses Kysely | Add Drizzle, Prisma or MongoDB first |
| Prisma: `Better Auth stores "user" in a model User, which is not in your Prisma contract` | `schema.prisma` lacks the model, or the contract is older than the schema | Add it, then `tmn db generate` and `tmn db migrate` |
| Prisma 7: `Model user does not exist in the database`, or `Invalid db[model].create() invocation` naming a field | `schema.prisma` lacks it, or the client is older than the schema | Add it, then `tmn db migrate` and `bunx prisma generate` |
| MongoDB: `Transaction numbers are only allowed on a replica set member or mongos` | A single server without a replica set | Run `mongod --replSet rs0`, or use Atlas |
| MongoDB: a sign-up stays after `transaction()` failed | The adapter has the `client` option, or `@temenosjs/mongodb` is 1.3.0 or older | Remove `client`, and update the plugin |
| `Invalid origin` when signing in | `BETTER_AUTH_URL` is not the address in the browser | Set it to that address |

## Related

- [Authentication](/guides/auth): sign-in limits, `/docs`, several ways to sign in
- [User dashboard](/guides/user-dashboard)
- [Database](/guides/database): Prisma and MongoDB in a Temenos JS app
- [Audit log](/guides/audit-log)
