# @temenosjs/gateway

The edge of a Temenos system: one public entry point in front of its services. It is a Temenos
app of its own, so it has health, readiness, metrics, CORS, security headers and rate limits like
any other.

```bash
bun add @temenosjs/gateway
```

```ts
// services/gateway/src/app.ts
import { gateway } from '@temenosjs/gateway'
import { jwt } from '@temenosjs/jwt'

export const app = createApp({ service: { name: 'gateway' } })
  .use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json` }))
  .use(
    gateway({
      routes: { '/catalog': 'catalog', '/loans': 'loans', '/members': 'members' },
      rateLimit: { max: 120, per: '1m', by: 'user' },
    }),
  )
```

- **Routing.** Each prefix goes to one service with the prefix taken off: `/catalog/books/b1` is
  `GET /books/b1` on the catalog service. The address comes from `<NAME>_URL` (`CATALOG_URL`), or
  in development from `temenos.workspace.ts`. A route can be `{ service, timeout, retry, bulkhead,
  breaker }`; calls get the same timeout (3 s), retries of safe methods, circuit breaker and limit
  of calls in flight as `service()` clients. A service that is down or too slow answers `503`/`504`
  in the standard error body.
- **Streams and sockets.** An event stream (`Accept: text/event-stream`) is passed on as it
  arrives; the timeout covers only the wait for the service's headers. A WebSocket is joined to
  the service's own `.ws()` route with the user in the service token, messages untouched both ways.
- **Auth at the edge** (`auth: 'verify'`, the default). The gateway's own auth plugin checks who
  the user is, once. The user goes on in a signed service token (`SERVICE_SECRET`), and the
  `authorization` and `cookie` headers stay at the gateway. The service sees the user
  (`currentUser()`), and sees the call as one from outside: `callerService()` is `null` and its
  `internal` routes refuse it. `auth: 'pass'` sends those headers on for services that check them
  themselves.
- **Closed routes.** A service's `/internal`, `/health`, `/ready`, `/metrics` and `/docs` routes are
  never reachable through the gateway (`404`).
- **Rate limits.** `rateLimit` sets the limit of calls through the gateway, by client address or by
  user; without it the app's own limit (`createApp({ security: { rateLimit } })`) applies.
- **One API reference.** The gateway's `/docs` shows every service's routes under its prefix, with
  their schemas, errors and tags (`docs: false` turns it off). It is read from the services the
  first time it is asked for; a service that could not be read is named on the page.

A typed client over the whole system, for a frontend:

```ts
import { treaty } from '@elysiajs/eden'
import type { SystemApp } from 'temenos/services'
import type { App as CatalogApp } from '@library/catalog'
import type { App as LoansApp } from '@library/loans'

const api = treaty<SystemApp<{ catalog: CatalogApp; loans: LoansApp }>>('https://api.library.example')
const { data: book } = await api.catalog.books({ id: 'b1' }).get()
```

See the [microservices guide](https://temenosjs.github.io/temenos/guides/microservices#the-gateway).
