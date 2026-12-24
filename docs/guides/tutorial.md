# Your first API

This is part 1 of 2. You will build a small library API in about half an hour: a list of books anyone can read, an admin who adds books, and members who borrow them. You will use typed errors, validation, roles, a test, the API reference and a typed client.

Before you start, install the `tmn` command and create an app ([Install](/guides/installation) explains both), with a JWT login and no database so there is nothing else to set up:

```bash
bun add -g temenos    # once: installs the tmn command
tmn new library-api --database none --auth jwt --queue none --yes --install
cd library-api && cp .env.example .env
```

Put a secret of at least 32 characters in `JWT_SECRET` in `.env` (`openssl rand -base64 32` makes one). The user type in `src/auth/user.ts` has the roles `admin` and `member`.

## 1. Create the module

Every feature is a module of four files in `src/modules/` ([Project structure](/guides/project-structure)). Make the folder and its files:

```bash
tmn gen module books
```

This writes `books.schema.ts`, `books.service.ts`, `books.routes.ts` and `books.test.ts`, and adds `.use(booksRoutes)` to `src/app.ts`. In the next steps you replace the whole content of each of the four files.

## 2. Say what a book looks like

```ts include=snippets/tutorial/src/modules/books/books.schema.ts
```

`t` builds a schema that does three jobs: it checks the request, it types the handler, and it becomes the API reference. `Book` is what the API returns, `NewBook` is what a client may send.

## 3. Write the logic

The service holds the rules. It knows nothing about HTTP, so you can call it from a job or a test as well.

```ts include=snippets/tutorial/src/modules/books/books.service.ts
```

`NotFoundException` and `ConflictException` are built in. Throwing one gives the client the right status and an error body with a code (step 6). This tutorial keeps the books in memory so it needs no database; the [database guide](/guides/database) swaps the `Map` for a table without changing the routes.

## 4. Add the routes

```ts include=snippets/tutorial/src/modules/books/books.routes.ts
```

Each route says who may call it:

- `GET /books` is `public`: no login.
- `POST /books` needs the `admin` role.
- `POST /books/:id/borrow` has no option, so any logged-in user may call it. The default is closed: a route without `public` needs a login.

`body` and `params` are checked before the handler runs, and `response` shapes what is sent back. `t.Numeric()` turns the `:id` text into a number.

## 5. See it mounted

`tmn gen module` already added the module to `src/app.ts`, so there is nothing to change. The file looks like this, plugins first and modules after:

```ts
import { createApp } from 'temenos'
import { jwt } from '@temenosjs/jwt'
import './auth/user'
import { env } from './config/env'
import { booksRoutes } from './modules/books/books.routes'

// Plugins go first, then your modules (`tmn gen module <name>` adds them below).
export const app = createApp({
  docs: { title: 'library-api' },
})
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(booksRoutes)

// The type the frontend imports for a typed client.
export type App = typeof app
```

Start the server with `tmn dev` and open `http://localhost:3000/docs`: the three routes are there with their schemas and their possible errors.

## 6. See the errors

Every error has the same shape, with a stable `code` you can switch on and a `requestId` to find it in the logs.

Borrowing a book that does not exist, `404`:

```json
{ "statusCode": 404, "error": "Not Found", "message": "Book 99 not found", "code": "NOT_FOUND", "requestId": "b1m8pm2" }
```

Adding a book with an empty title, `400`:

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "Validation failed",
  "code": "VALIDATION_FAILED",
  "requestId": "b1m8pm1",
  "fields": [{ "path": "title", "message": "Must be at least 1 characters" }]
}
```

A request without a login is `401 UNAUTHORIZED`, and a member who adds a book is `403 FORBIDDEN`. To give a rule its own code, such as `ALREADY_ON_LOAN`, see [Errors](/guides/errors).

## 7. Test it

`temenos/testing` runs the app in the same process, with a typed client and a fake login, so the test reads like the story above.

```ts include=snippets/tutorial/src/modules/books/books.test.ts
```

Run it with `tmn test`. `t.as('member-1')` logs in as a member without a token; `t.as({ id, role })` sets the role (with Better Auth pass a whole user, `email` and `name` too: see [Testing](/guides/testing)).

## 8. Call it from a frontend

For a site made with Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart or Vite, one command writes the typed client and an `/api` route that keeps login cookies working:

```bash
tmn client ../web
```

[Connect a site](/guides/frontend) shows what it writes and how to call the API from a page.

Code that runs in the same repository can also use the type directly. `src/app.ts` exports `type App`, and code that imports only that type gets a typed client with no code generation:

```ts include=snippets/tutorial/client.ts#client
```

`data` is `Book[]` and `error` carries the error codes the routes document. Eden turns strings that look like dates into `Date` objects, although the type says `string`. `@elysiajs/eden` must be installed in the frontend (`bun add @elysiajs/eden`). The API reference at `/docs` is described in [API reference](/guides/api-reference).

## Check your work

```bash
tmn test
tmn routes     # who may call each route
tmn doctor     # the module rules, then boots the app
```

## Next: part 2

[Part 2](/guides/tutorial-2) takes this same app to production. The books go into Postgres, borrowing gets its own error code, members sign up and log in with a password, and the app is built and deployed.

## Where to go next

| You want to | Read |
|---|---|
| Store the books in Postgres, log in for real and deploy | [Your first API, part 2](/guides/tutorial-2) |
| Give a rule its own error code | [Errors](/guides/errors) |
| Log people in | [Authentication](/guides/auth) |
| Send an email when a book is borrowed | [Mail](/guides/mail) and [Events](/guides/events) |
| Deploy | [Graceful shutdown](/guides/graceful-shutdown) and [Operations](/guides/operations) |
| See complete apps: Postgres, plugins, AI, services | [Examples](/guides/examples) |

## Related

- [Your first API, part 2](/guides/tutorial-2)
- [Project structure](/guides/project-structure)
- [Routes](/guides/routes)
- [Test your routes](/guides/testing)
