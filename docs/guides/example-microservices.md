# Example: split an app into services

You will split the [library API](/guides/example-library) into two services: **catalog**, which owns the books, and **loans**, which owns the loans and asks the catalog about a book before lending it. The call between them is typed end to end, signed with a service token, and turns into a clear `503` when the catalog is down.

| | |
|---|---|
| You build | A two-service system with one typed call and one internal route |
| You use | `temenos.workspace.ts`, `createApp({ service })`, `service<App>()`, `routes(prefix, { internal: true })`, `SERVICE_SECRET` |
| You need | The library example, and two Postgres databases |
| Time | About 30 minutes |

**Split only when you need to.** One app with clean modules is simpler to run, test and change. A module becomes a service when it needs to scale, deploy or be owned on its own. Because modules already talk only through their services, the split below changes little code.

## 1. Create the system

```bash
bun add -g temenos    # once: installs the tmn command
tmn new system library
cd library
bun install   # tmn comes with the system's packages
tmn gen service catalog --database postgres --auth jwt --queue none --yes
tmn gen service loans --database postgres --auth jwt --queue none --yes
bun install
```

`tmn new system` writes the root of the repository: a `package.json` with workspaces and a `temenos.workspace.ts` that names the services. Each `tmn gen service` writes a whole Temenos JS app in `services/<name>` and adds it to the workspace with the next free port:

```ts include=snippets/examples/services/temenos.workspace.ts#workspace
```

```
temenos.workspace.ts
services/
  catalog/   package.json (@library/catalog)  src/app.ts  src/modules/
  loans/     package.json (@library/loans)    src/app.ts  src/modules/
```

Each service has its own `.env`, database and migrations. Move `src/modules/books` from the library app to `services/catalog/src/modules/`, and `src/modules/loans` to `services/loans/src/modules/`.

## 2. Give each service a name and a shared secret

```ts include=snippets/examples/services/services/catalog/src/config/env.ts#env
```

Add `SERVICE_SECRET` to the `env.ts` that `tmn gen service` wrote, so a service refuses to start without it. It is the same long random value in every service (`openssl rand -base64 32`, in the system's `.env`). It signs every call between them, so a service can tell a call from another service apart from a call from the internet.

```ts include=snippets/examples/services/services/catalog/src/app.ts#app
```

`tmn gen service` already wrote `service: { name: 'catalog' }`. It is the app's identity: its calls are signed with it, and a call is accepted only if it is meant for it.

## 3. The catalog: an internal route

The loans service needs a book's title and number of copies. Give it a route of its own rather than the public one, so the catalogue's public API can change without breaking loans:

```ts include=snippets/examples/services/services/catalog/src/modules/books/books.service.ts#stock
```

```ts include=snippets/examples/services/services/catalog/src/modules/books/books.routes.ts#routes
```

`internal: true` makes a module answer only calls that carry a valid service token. A browser gets `401 SERVICE_TOKEN_REQUIRED`, and the routes are left out of `/docs`.

## 4. Loans: call the catalog

One client per service, typed with the other service's `App`. Only the type is imported, so no catalog code runs in the loans service. Add `"@library/catalog": "workspace:*"` to the loans service's `package.json` to import it by name:

```ts include=snippets/examples/services/services/loans/src/clients.ts#client
```

The loans table keeps the book's id, without a foreign key, since the books are in another database:

```ts include=snippets/examples/services/services/loans/src/modules/loans/loans.schema.ts#schema
```

`borrow` asks the catalog, then applies the rules in its own database:

```ts include=snippets/examples/services/services/loans/src/modules/loans/loans.service.ts#borrow
```

- The call reads like a typed client in a test: `data` is the catalog's answer, and `error.status === 404` narrows `error.value.code` to the catalog's own codes.
- `if (error) throw error` covers every other failure. A timeout, an unreachable catalog or an open circuit becomes `503 SERVICE_UNAVAILABLE` for the member, and a `4xx` from the catalog becomes `502 BAD_GATEWAY`.
- The member's identity travels with the call, so the catalog knows who it acts for (`user`), and `callerService()` there returns `'loans'`.
- In one database, `.for('update')` locked the book's row. Here the row is elsewhere, so `pg_advisory_xact_lock` locks the book's id in the loans database for the length of the transaction. Rules that spanned one transaction need this kind of thought when you split.

The routes do not change at all:

```ts include=snippets/examples/services/services/loans/src/modules/loans/loans.routes.ts#routes
```

## 5. Run and check the system

```bash
tmn dev --all                  # every service on its port, one log
tmn dev --all --grep k3j9x0a1  # only the lines of one request, across services
tmn doctor --system            # the boundaries between the services
```

`tmn dev --all` gives each service its `PORT`, every other service's address as `<NAME>_URL` and the system's `SERVICE_SECRET`. `tmn doctor --system` fails when a service imports another service's tables or migrations, or calls a service the workspace does not have, and lists every `internal` module so you can review what other services may call.

In production, set `CATALOG_URL` in the loans service's environment. With `NODE_ENV=production` the app refuses to start without it, naming the variable. Every call has a 3 second timeout, retries for safe methods, a circuit breaker and a limit of 100 calls in flight; [Microservices](/guides/microservices) lists the defaults and how to change them.

## 6. Test across services

The loans test starts the real catalog in its own process with its own database, as in production, and points the client at it with `CATALOG_URL`:

```ts include=snippets/examples/services/services/loans/src/modules/loans/loans.test.ts#test
```

The last step stops the catalog: the member gets `503 SERVICE_UNAVAILABLE` with a request id, and the logs of both services carry that id, so one request can be followed across them.

## Related

- [Microservices](/guides/microservices): the workspace, clients, tokens and internal routes in full
- [Calling other services](/guides/http): `http` and `circuitBreaker` for services that are not Temenos JS apps
- [Example: a library API with Postgres](/guides/example-library)
