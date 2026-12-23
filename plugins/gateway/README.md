# @temenosjs/gateway

One public address in front of the services of a [system](https://temenosjs.github.io/temenos/guides/microservices). It sends each request to the right service, checks who the user is once, limits how much a client may ask for, and shows one API reference for everything. It is a small Temenos JS app of its own, so it has health checks, metrics, CORS and security headers like the others.

An app that is not split into services does not need it.

## Install

Make a service for it, then add the plugin there:

```bash
tmn gen service gateway
cd services/gateway && bunx temenos add gateway
```

This adds the package and writes `.use(gateway({ routes: { '/catalog': 'catalog' } }))` in `src/app.ts`. You fill in the routes.

## Set it up

1. Tell the gateway where the services are. On your machine it reads `temenos.workspace.ts`, so there is nothing to do. In production set one variable for each service, named after it:

   ```bash
   CATALOG_URL=http://catalog:3000
   LOANS_URL=http://loans:3000
   MEMBERS_URL=http://members:3000
   ```

2. Give the gateway and every service the same `SERVICE_SECRET`. The gateway signs the user into each call with it, and the services refuse a call that is not signed:

   ```bash
   SERVICE_SECRET=...   # openssl rand -base64 32
   ```

3. Open only the gateway to the internet. The services stay on your private network.

## Usage

```ts
// services/gateway/src/app.ts: the one address the outside world talks to
import { gateway } from '@temenosjs/gateway'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import { env } from './config/env'

export const app = createApp({ service: { name: 'gateway' }, docs: { title: 'Library API' } })
  // checks each login once, with the public key the members service publishes
  .use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json`, issuer: 'members' }))
  .use(
    gateway({
      routes: {
        '/catalog': 'catalog', // GET /catalog/books goes to the catalog as GET /books
        '/members': 'members', // /members/accounts/sessions, /members/fines
        '/lending': 'loans', // POST /lending/loans goes to the loans service as POST /loans
      },
      rateLimit: { max: 120, per: '1m', by: 'user' },
    }),
  )

export type App = typeof app
```

Each prefix goes to one service, with the prefix taken off:

| The client asks | The service gets |
|---|---|
| `GET /catalog/books/b1` | catalog: `GET /books/b1` |
| `POST /lending/loans` | loans: `POST /loans` |

- **Sign-in.** The gateway's own login plugin (`jwt()` above) checks the user. The service sees them with `user` and `currentUser()`, and never sees the token or the cookie.
- **Closed routes.** `/internal`, `/health`, `/ready`, `/metrics`, `/heap` and `/docs` of a service answer `404` through the gateway.
- **One reference.** The gateway's `/docs` shows the routes of all services.
- **Streams and WebSockets** pass through as they are.

### A route with its own settings

A route can be an object, with the same settings as a [`service()` client](https://temenosjs.github.io/temenos/guides/microservices#calling-another-service):

```ts
gateway({
  routes: {
    '/catalog': 'catalog',
    '/reports': { service: 'reports', timeout: '20s', retry: false }, // slow, and only once
  },
})
```

### A typed client for the frontend

```ts
import { treaty } from '@elysiajs/eden'
import type { App as CatalogApp } from '@library/catalog'
import type { App as LoansApp } from '@library/loans'
import type { SystemApp } from 'temenos/services'

// '/catalog' and '/loans' are the gateway's prefixes
type Library = SystemApp<{ catalog: CatalogApp; loans: LoansApp }>

export const api = treaty<Library>('https://api.library.example')

export const findBook = async (id: string) => {
  const { data: book, error } = await api.catalog.books({ id }).get()
  return error ? null : book
}
```

## Options

| Option | Default | What it does |
|---|---|---|
| `routes` | required | The prefix, and the service it goes to: a name, or `{ service, timeout, retry, bulkhead, breaker }` |
| `auth` | `'verify'` | `'verify'` checks the user here and passes them on, signed. `'pass'` sends the `authorization` and `cookie` headers on, for services that check them themselves |
| `rateLimit` | the app's own | How many calls a client may make, such as `{ max: 120, per: '1m', by: 'user' }` |
| `docs` | `true` | Shows the services' routes in the gateway's `/docs` |

## Environment variables

| Variable | What it is |
|---|---|
| `<NAME>_URL` | The address of a service: `CATALOG_URL` for `catalog` |
| `SERVICE_SECRET` | The secret the services share |

## When it fails

| The client gets | Why |
|---|---|
| `404` | No route for the prefix, or a closed route of a service |
| `401` | The login is missing or not valid |
| `429` | More calls than `rateLimit` allows |
| `503` | The service is down, or the circuit breaker is open after many failures |
| `504` | The service did not answer in time (3 seconds, unless the route says otherwise) |

Reads (`GET`) are tried again before the client sees an error. Writes are not, since a second try could do the work twice. With several gateway instances, add [`@temenosjs/redis`](https://temenosjs.github.io/temenos/reference/plugins/redis) so they count rate limits together.

## Testing

`testSystem()` runs the gateway and the services in one process, with no ports:

```ts
const gw = system.gateway
const kiran = await join('Kiran', 'kiran@example.com')

// signing in answers a token, signed with the members service's private key
const session = await gw.request('/members/accounts/sessions', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'kiran@example.com', password: 'correct horse battery' }),
})
expect(((await session.json()) as { token: string }).token).toBeString()

// the gateway checks the login once and passes the user on to every service
// (in tests, `user` stands for a checked token)
const me = await gw.request('/members/accounts/me', { user: kiran })
expect(await me.json()).toMatchObject({ name: 'Kiran' })
expect((await gw.request('/lending/loans', { user: kiran })).status).toBe(200)
expect((await gw.request('/lending/loans')).status).toBe(401)

// routes only services may call are not reachable from outside
const standing = await gw.request(`/members/internal/members/${kiran.id}/standing`, {
  user: kiran,
})
expect(standing.status).toBe(404)
```

See the [microservices guide](https://temenosjs.github.io/temenos/guides/microservices#the-gateway).
