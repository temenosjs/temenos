# Path: an API for a web or mobile app

You are building the backend of an app people sign up to: data in Postgres, email-and-password login, lists with paging and search, file uploads, and a typed client for your frontend. At the end you have a tested API that runs in production.

## 1. Create the app

```bash
bun add -g temenos    # once: installs the tmn command
tmn new library-api --database postgres --auth better-auth --queue pg-boss --yes --install
cd library-api && cp .env.example .env    # then fill in the values it lists
docker run -d --name library-api-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_api postgres:17    # or your own Postgres
tmn db generate && tmn db migrate    # the login tables
```

Better Auth keeps users and sessions in your Postgres, and pg-boss runs background jobs there, so Postgres is the only server you need. When members upload files such as book covers, add a bucket. Without one, files go to the local disk:

```bash
tmn add s3 --yes
```

## 2. Build it, in this order

1. [Your first API](/guides/tutorial) and [part 2](/guides/tutorial-2): modules, routes, roles, typed errors and tests, then Postgres, login and a deploy. About an hour for both.
2. [Resources](/guides/resource): `tmn gen resource books` writes a table and its five CRUD routes with roles.
3. [Lists](/guides/lists): paging, filters, sorting and search from the query string.
4. [Validation](/guides/validation) and [common schemas](/guides/common-schemas): `Email()`, `Phone()`, `Money()` and your own rules.
5. [Authentication](/guides/auth#better-auth): sign-up, login and sessions with Better Auth.
6. [Authorization](/guides/authorization): roles, and "only the member who owns this loan".
7. [File storage](/guides/storage): uploads, and signed links to download them.
8. [Connect a site](/guides/frontend): `tmn client ../web` gives a Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart or Vite site a typed client and working login cookies.
9. [API reference](/guides/api-reference): `/docs` for everyone else who calls the API.

## 3. Copy a finished example

[A library API with Postgres](/guides/example-library) is this path as tested code: two modules, rules in a transaction, typed errors and rollback tests.

## 4. Before you ship

- `tmn doctor` passes, and `tmn routes` shows who may call each route.
- A login route allows a few tries per window: see [Rate limiting](/guides/rate-limiting).
- `/health` and `/ready` are wired to the platform's probes: see [Deploy to production](/guides/deployment).

## Related

- [What are you building?](/guides/start)
- [Choose your setup](/guides/setup)
- [Testing](/guides/testing)
