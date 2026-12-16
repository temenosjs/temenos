# Example: a library API with Postgres

You will build a complete library API backed by Postgres: a catalogue anyone can browse, librarians who add books, and members who borrow and return them under two rules. Every file below is the real code of a tested app, so you can copy it as it is.

| | |
|---|---|
| You build | `books` (plain CRUD) and `loans` (a module with rules) |
| You use | `tmn new`, `tmn gen`, `resource()`, `transaction()`, typed errors, `tmn db`, rollback tests |
| You need | Bun and a Postgres you can reach (`docker run -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17` is enough) |
| Time | About 30 minutes |

If you have not built anything with Temenos yet, [Your first API](/guides/tutorial) is shorter and needs no database.

## 1. Create the app

```bash
bunx temenos new library --database postgres --auth jwt --queue none --yes
cd library && bun install && cp .env.example .env
```

In `.env`, set `DATABASE_URL` to your Postgres and `JWT_SECRET` to 32 characters or more (`openssl rand -base64 32`). The app reads both when it starts and stops with a clear message if one is missing:

```ts include=snippets/examples/library/src/config/env.ts#env
```

Say once what a logged-in user looks like. A token's claims become `user`, typed in every handler:

```ts include=snippets/examples/library/src/auth/user.ts#user
```

## 2. Books: a table is enough

The catalogue has no rules beyond who may change it, so `resource()` writes the five routes for you.

```bash
bunx tmn gen resource books
```

Replace the columns in the table it wrote:

```ts include=snippets/examples/library/src/modules/books/books.schema.ts#schema
```

Then say who may do what, and what a client may filter, sort and search by:

```ts include=snippets/examples/library/src/modules/books/books.routes.ts#routes
```

`GET /books?filter[author]=Ruskin%20Bond&search=umbrella&sort=title` now works, with `{ data, meta }` paging. Because `isbn` is unique, adding the same ISBN twice answers `409 DUPLICATE` with `field: "isbn"`, with no code from you. The [resource guide](/guides/resource) has every option.

## 3. Loans: a module with rules

Borrowing has rules, so it gets a module of its own with a service:

```bash
bunx tmn gen module loans
```

The table, and what the API sends back:

```ts include=snippets/examples/library/src/modules/loans/loans.schema.ts#table
```

```ts include=snippets/examples/library/src/modules/loans/loans.schema.ts#api
```

Each entry of `errors()` becomes an exception you can throw, a documented response in `/docs` and a typed error code for clients.

## 4. Write the rules in the service

The service knows nothing about HTTP. It starts with what every method shares:

```ts include=snippets/examples/library/src/modules/loans/loans.service.ts#head
```

`borrow` checks both rules and writes the loan in one transaction:

```ts include=snippets/examples/library/src/modules/loans/loans.service.ts#borrow
```

- `transaction()` makes every query through `db` inside it, in any service, part of the same transaction. A thrown error rolls it all back.
- `.for('update')` locks the book's row until the transaction ends. Two members asking for the last copy at the same moment take turns, so the second one sees the first loan and gets `NO_COPY_LEFT`.

Returning a book and listing your own loans:

```ts include=snippets/examples/library/src/modules/loans/loans.service.ts#others
```

## 5. Add the routes

```ts include=snippets/examples/library/src/modules/loans/loans.routes.ts#routes
```

The routes are thin: they say who may call, what comes in and what goes out, and hand over to the service. Without `public`, a route needs a login.

## 6. Mount it and create the tables

`tmn gen` already added both modules to `src/app.ts`:

```ts include=snippets/examples/library/src/app.ts#app
```

Create the tables from the schema files, then start the server:

```bash
bunx tmn db generate --name books-and-loans
bunx tmn db migrate
bun run dev
```

Open `http://localhost:3000/docs` to see every route with its inputs and errors. When the last copy is already out, a member who asks for it gets:

```json
{
  "statusCode": 409,
  "error": "Conflict",
  "message": "Every copy of this book is on loan",
  "code": "NO_COPY_LEFT",
  "requestId": "b6jplj4"
}
```

## 7. Test the rules

`database: 'rollback'` runs each test in one transaction on your real Postgres and undoes it at the end, so tests need no cleanup and never see each other's rows.

```ts include=snippets/examples/library/src/modules/loans/loans.test.ts#test
```

Run `bun test`. Point the tests at a separate database (`DATABASE_URL` in `.env.test`) so they never touch your development data.

**Note:** in a rollback test, a request whose SQL statement fails (a unique column, a foreign key) ends the shared test transaction. Put such a request last in its test.

## 8. Check your work

`tmn routes` shows who may call each route. Read it before you ship:

```
METHOD  PATH               ACCESS      TAG    INPUT        ERRORS
GET     /books             public      Books  query        400 500
POST    /books             role admin  Books  body         400 401 403 500
DELETE  /books/:id         role admin  Books  params       400 401 403 404 500
GET     /books/:id         public      Books  params       400 404 500
PATCH   /books/:id         role admin  Books  body,params  400 401 403 404 500
GET     /loans             login       Loans  -            401 409 500
POST    /loans             login       Loans  body         400 401 409 500
POST    /loans/:id/return  login       Loans  params       400 401 404 409 500
```

`tmn doctor` checks the module rules, the migrations and the database, then starts the app and asks `/ready`:

```
ok    module-files: 2 modules with the four files each
ok    routes-no-database: no routes file touches the database
ok    module-imports: modules import only each other's service and schema files
ok    migrations: 1 migration, all applied
ok    app: the app loads, 8 routes (environment valid)
ok    ready: /ready answers 200 (database and plugins healthy)
```

## Where to go next

| You want to | Read |
|---|---|
| Email members, fine late returns, take payments | [Example: add plugins](/guides/example-plugins) |
| Suggest books with an AI model | [Example: an AI feature](/guides/example-ai) |
| Have a coding agent build the next module | [Example: build with a coding agent](/guides/example-coding-agent) |
| Deploy it | [Deployment](/guides/deployment) |

## Related

- [Use your database](/guides/database)
- [`resource()`](/guides/resource)
- [Errors](/guides/errors)
- [Test your routes](/guides/testing)
