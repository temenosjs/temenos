# Your first API, part 2: store, log in, ship

In [part 1](/guides/tutorial) the books lived in memory and every login was a fake one from the tests. In this part you take the same app all the way to production: the books go into Postgres, a rule gets its own error code, members sign up and log in with a password, the tests run against a real database, and the app is built and deployed.

| | |
|---|---|
| You start with | The `library-api` app from [part 1](/guides/tutorial) |
| You use | `tmn add`, `tmn db`, `errors()`, `temenos/crypto`, `sign()`, rollback tests, `tmn build` |
| You need | A Postgres you can reach: `docker run -d --name library-api-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_api postgres:17` is enough |
| Time | About 30 minutes |

## 1. Add Postgres

```bash
tmn add drizzle
```

`tmn add` shows every change before it makes it, then installs the packages:

```text
Changes:
  package.json             add @temenosjs/drizzle ^1, drizzle-orm ^0.45, drizzle-kit ^0.31
  src/app.ts               import { drizzle } from '@temenosjs/drizzle' and .use(drizzle(db))
  src/config/env.ts        add DATABASE_URL
  .env.example             add DATABASE_URL
  drizzle.config.ts        create
  src/database/db.ts       create
  src/database/schema.ts   create
  src/database/seed.ts     create
```

Copy the new `DATABASE_URL` line from `.env.example` to `.env`. It fits the Postgres from the `docker run` line above; for another one, change it. The app now reads it when it starts:

```ts include=snippets/tutorial-2/src/config/env.ts#env
```

## 2. Turn the books into a table

Put this at the top of `books.schema.ts`, in place of its `import` line. The two schemas from part 1 stay below it as they are:

```ts include=snippets/tutorial-2/src/modules/books/books.schema.ts#table
```

`src/database/schema.ts` lists every module's tables for the migration tool. Add the books to it (`tmn gen resource` does this for you, `tmn gen module` does not know your tables):

```ts include=snippets/tutorial-2/src/database/schema.ts#books
```

Write the migration and apply it:

```bash
tmn db generate     # src/database/migrations/0000_….sql
tmn db migrate      # applied to DATABASE_URL
```

## 3. Give the rule its own error code

In part 1 a second borrow answered the generic `409 CONFLICT`. A client that wants to show "someone else has this book" needs a code it can rely on. Add it at the end of `books.schema.ts`:

```ts include=snippets/tutorial-2/src/modules/books/books.schema.ts#errors
```

Pass it to the routes with `errors`, so `/docs` lists it and the typed client knows it. Nothing else in the routes file changes:

```ts include=snippets/tutorial-2/src/modules/books/books.routes.ts#routes
```

## 4. Swap the Map for the table

The service keeps the same three methods, so the routes still work with no other change. Only what is inside the methods changes:

```ts include=snippets/tutorial-2/src/modules/books/books.service.ts#service
```

- `db` is plain Drizzle. Every query joins the request's transaction on its own ([Database](/guides/database)).
- `borrow` changes the row only while it is still `available`, in one statement. When two members ask at the same moment, one gets the book and the other gets `ALREADY_ON_LOAN`. There is no gap between a check and a write.
- `reset()` is gone: the tests in step 8 roll the database back instead.

## 5. Let members sign up and log in

A login is its own module:

```bash
tmn gen module members
```

The table stores a hash of each password, never the password itself. Replace `members.schema.ts` with these two blocks:

```ts include=snippets/tutorial-2/src/modules/members/members.schema.ts#table
```

```ts include=snippets/tutorial-2/src/modules/members/members.schema.ts#api
```

The service hashes the password at sign-up. At login it checks the password and signs a token that expires after one hour:

```ts include=snippets/tutorial-2/src/modules/members/members.service.ts#service
```

The routes are `public`, because nobody can be logged in before they log in. Each route allows 5 tries per 15 minutes from one address:

```ts include=snippets/tutorial-2/src/modules/members/members.routes.ts#routes
```

Add the new table to `src/database/schema.ts`, then run `tmn db generate` and `tmn db migrate` again:

```ts include=snippets/tutorial-2/src/database/schema.ts#members
```

In `src/app.ts`, put both plugins first and both modules after them:

```ts include=snippets/tutorial-2/src/app.ts#app
```

**Note:** `hash()` and `verify()` from `temenos/crypto` use a slow, salted algorithm, so a stolen table does not give away the passwords. A wrong email and a wrong password get the same answer, so the login does not tell anyone which emails have an account.

## 6. Make the first admin

Nobody can sign up as an admin. The first admin comes from a seed, which you run once on each database:

```ts include=snippets/tutorial-2/src/database/seed.ts#seed
```

```bash
ADMIN_EMAIL=librarian@example.com ADMIN_PASSWORD='a long admin passphrase' tmn db seed
```

## 7. Try it

Start the app with `bun run dev`, then log in as the admin and add a book:

```bash
curl -s localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"librarian@example.com","password":"a long admin passphrase"}'
# {"token":"eyJhbGciOiJIUzI1NiJ9…"}
ADMIN_TOKEN=eyJhbGciOiJIUzI1NiJ9…   # the token from the answer

curl -s localhost:3000/books -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"title":"Malgudi Days","author":"R. K. Narayan"}'
# {"id":1,"title":"Malgudi Days","author":"R. K. Narayan","available":true}
```

Sign up a member with `POST /auth/register`, log in as that member, and borrow the book twice. The second borrow answers with the new code:

```json
{ "statusCode": 409, "error": "Conflict", "message": "This book is already on loan", "code": "ALREADY_ON_LOAN", "requestId": "y6t7xn6" }
```

A wrong password answers `401`:

```json
{ "statusCode": 401, "error": "Unauthorized", "message": "The email or the password is wrong", "code": "INVALID_LOGIN", "requestId": "y6t7xn7" }
```

## 8. Test against Postgres

Replace `books.test.ts` from part 1, whose `reset()` no longer exists. With `database: 'rollback'`, each test runs inside a transaction that is rolled back at the end, so the tests can run in any order on the same database. Both test files start with these lines:

```ts
import { afterEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from '../../app'

// ends the transaction, also when a test fails
let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})
```

Then come the tests:

```ts include=snippets/tutorial-2/src/modules/books/books.test.ts#test
```

```ts include=snippets/tutorial-2/src/modules/members/members.test.ts#test
```

`t.as()` logs a test in without a token, so these tests do not need to log in first. They use the database in `.env` and leave nothing behind in it. [Testing](/guides/testing) has the setup for CI.

## 9. Ship it

Check the whole project first. `tmn doctor` checks the module rules and the versions, then starts the app and calls `/ready`:

```bash
bun run test
tmn doctor
```

`tmn new` wrote a `Dockerfile`. Build the image, apply the migrations, then start it:

```bash
docker build -t library-api .
docker run --rm --env-file .env.production library-api bun run tmn db migrate
docker run -d --env-file .env.production -p 3000:3000 library-api
```

- **Secrets.** `.env.production` stays out of the image and out of git. Give the platform `JWT_SECRET` and `DATABASE_URL` from its secret store. Run the seed once with the admin variables, then remove them.
- **Probes.** Point the platform's health check at `/health` (the process is running) and its readiness check at `/ready` (the database answers).
- **API reference.** `/docs` is off in production unless you turn it on ([Create your app](/guides/create-app)).
- **More than one instance.** Rate limits are kept in memory by default, one copy per instance. Run `tmn add redis` before you start a second instance, so the 5 login tries are counted across all of them. `tmn doctor` warns you about this.

Without Docker, `tmn build` writes `dist/main.js`, and `bun run start` runs it with `NODE_ENV=production`. [Deploy to production](/guides/deployment) covers platforms, migrations and shutdown in detail.

## Check your work

```bash
bun run test
tmn routes     # /auth/* public, POST /books admin, borrow for anyone logged in
tmn doctor
```

## Where to go next

| You want to | Read |
|---|---|
| Borrowing limits and due dates, with a loans table | [A library API with Postgres](/guides/example-library) |
| Sign-in with Google, sessions and email checks out of the box | [Authentication](/guides/auth) |
| Email the member when a book is borrowed | [Events](/guides/events) and [Mail](/guides/mail) |
| Pick the next steps for what you are building | [What are you building?](/guides/start) |

## Related

- [Your first API, part 1](/guides/tutorial)
- [Database](/guides/database)
- [Errors](/guides/errors)
- [Deploy to production](/guides/deployment)
