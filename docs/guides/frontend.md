# Connect a site

One command connects a site to your API: typed calls from every page, login cookies that work, and no CORS to set up. It knows Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart and Vite.

```bash
# in the API's folder, with the site next to it
tmn client ../web
```

Create the site first with its own command (`bun create next-app web`). Then install in the site and start both:

```bash
cd ../web && bun install && bun run dev
```

## What it writes

| File | What it is |
|---|---|
| `lib/api.gen.ts` | The type of every route, in one file that imports nothing. `tmn dev` writes it again when a route changes |
| `lib/api.ts` | `api`, the typed client. Yours to change |
| the `/api` route | Passes requests on to the API. Yours to change |

It also adds `temenos`, `@elysiajs/eden` and `elysia` to the site's `package.json`, and the types file to `clients` in `temenos.config.ts`. A file you already have is kept (`--force` replaces it). The browser gets a few kilobytes: nothing of the API is in the site's bundle.

## How a call travels

- **In the browser** `api` calls the site's own `/api/...`, and that route passes the call on. The browser only talks to one address, so the login cookie is first-party and CORS never comes up.
- **While a page renders on the server** `api` calls the API directly, as the visitor: their cookie, `Authorization`, language, address and trace id go along, and nothing else of their request.

## Call the API from a page

In each kit, `unwrap()` gives the data or throws, which is what loaders and error pages expect.

### Next.js

```tsx
// src/app/books/page.tsx: a server component
import { unwrap } from 'temenos/frontend'
import { api } from '@/lib/api'

export default async function Page() {
  const books = await unwrap(api.books.get())
  return <ul>{books.map((book) => <li key={book.id}>{book.title}</li>)}</ul>
}
```

The page reads the visitor's request, so Next.js renders it for each visit. With Cache Components on, put the part that calls the API inside `<Suspense>`. For a page that is the same for everyone, make a second client without `request`: `apiClient<Api>()`.

### TanStack Start

```tsx
// src/routes/books.tsx
export const Route = createFileRoute('/books')({
  loader: () => unwrap(api.books.get()),
  component: Books,
})
```

### Astro

```astro
---
// src/pages/books.astro
import { unwrap } from 'temenos/frontend'
import { apiFor } from '../lib/api'

export const prerender = false
const books = await unwrap(apiFor(Astro.request).books.get())
---
```

Astro has no "current request" outside the page, so the server's client takes it: `apiFor(Astro.request)`. Scripts and islands use `api`. The site needs a server adapter (`npx astro add node`).

### SvelteKit

```ts
// src/routes/books/+page.server.ts
import { unwrap } from 'temenos/frontend'
import { api } from '../../lib/server/api'

export const load = async () => ({ books: await unwrap(api.books.get()) })
```

Components use `api` from `lib/api`.

### Nuxt

```vue
<script setup lang="ts">
import { unwrap } from 'temenos/frontend'

const api = useApi()
const { data: books } = await useAsyncData('books', () => unwrap(api.books.get()))
</script>
```

### React Router

```tsx
// app/routes/books.tsx
export const loader = ({ request }: Route.LoaderArgs) => unwrap(apiFor(request).books.get())
```

Components use `api`. The command adds the `/api` route to `app/routes.ts`.

### SolidStart

```tsx
const books = createAsync(() => unwrap(api.books.get()))
```

### Vite, and any other single-page app

```tsx
const { data: books } = useQuery({ queryKey: ['books'], queryFn: () => unwrap(api.books.get()) })
```

A plain Vite site has no server, so `/api` is passed on by whatever serves it. The command prints the `server.proxy` lines for `vite.config.ts`; give your web server or CDN the same rule. To call the API's own address instead, use `apiClient<Api>({ base: 'https://api.example.com' })` and list the site in the API's [CORS origins](/guides/security#cors).

### Another kit

`tmn client ../web` still writes the client and the types. Add one route for every method under `/api/*` that takes a web `Request` and returns `apiProxy()(request)`.

## Data, errors and types

```ts include=snippets/frontend/calls.ts#calls
```

`ApiError` has the fields of the API's error body: `status`, `code`, `message`, `requestId`, `fields` (for `400 VALIDATION_FAILED`) and `details`. When there was no answer at all, `code` is `API_UNREACHABLE`.

Dates in answers are strings, as they are in JSON. In a request body a `Date` or its string will do.

## Log people in

Sign-in goes through the same `/api` route, so the session cookie belongs to the site.

- **Better Auth:** `createAuthClient()` from `better-auth/react` (or `/vue`, `/svelte`, `/solid`) works without options. Set `BETTER_AUTH_URL` in the API's `.env` to the **site's** address: it is the one people and login providers see.
- **OAuth plugin:** set `APP_URL` in the API's `.env` to the site's address with `/api`, and register the callback there: `https://library.example/api/auth/google/callback`.
- **JWT kept by the page:** pass it with `apiClient<Api>({ headers: () => ({ authorization: 'Bearer …' }) })`.

## Go to production

| Where | Set | Why |
|---|---|---|
| The site | `API_URL=http://api:3000` | The API's address as the site's server reaches it. It can be a private one |
| The site | `TRUST_PROXY=1` when a CDN, a load balancer or the host's own edge stands in front of it | The site then reads the visitor's address from the `X-Forwarded-For` that proxy wrote, and tells the API. Count the proxies: two in a row is `TRUST_PROXY=2` |
| The API | `TRUST_PROXY=1` | Rate limits and logs then see each visitor. Without it all visitors share the address of the site's server, and one busy minute locks everyone out of the login |

The site never passes on an `X-Forwarded-For` the visitor wrote: anyone can type that header, and would use it to get a fresh rate limit on every request. So the API is told an address only when the site knows it. Without `TRUST_PROXY` on the site, the API sees every visitor at the address of the site's server.

A site that visitors reach directly (a Node or Bun server with nothing in front) has no such header to read. There the route gives the address the kit saw the connection from, as its second argument. `tmn client` writes that for SvelteKit, Astro, Nuxt, SolidStart and TanStack Start; a route file written before 1.15.1 needs the one line:

```ts
// SvelteKit: src/routes/api/[...path]/+server.ts
export const fallback: RequestHandler = ({ request, getClientAddress }) =>
  proxy(request, { address: getClientAddress })
```

Next.js and React Router do not tell a route the address of the connection, so a site on them needs a proxy in front and `TRUST_PROXY`. When `TRUST_PROXY` is set, the proxy's header is used before the kit's address: behind a proxy the connection the kit sees is the proxy's.

`TRUST_PROXY` on the API believes the `X-Forwarded-For` header, so use it when only your site or a proxy can reach the API. If a load balancer also stands between the site and the API, count it: `TRUST_PROXY=2`. See [Rate limiting](/guides/rate-limiting#trustproxy).

`TRUST_PROXY` on the site also believes the `X-Forwarded-Host` that arrives, because a proxy that changes `Host` puts the public name there. Make sure the proxy in front of the site writes that header itself, or removes the visitor's: some load balancers write only `X-Forwarded-For`, `-Proto` and `-Port` and pass a visitor's own `X-Forwarded-Host` through. The API does not believe the header on a request a browser marks as cross-site, so a page of another site gains nothing from it, but a client that is not a browser can then name any host.

In CI, fail the build when a route changed and the site's types did not:

```bash
bunx temenos client --check
```

## A site in another repository

Write only the types, and copy the file over (or publish it from CI):

```bash
tmn client --out api.gen.ts
```

## What does not go through `/api`

- **WebSockets.** A page route answers requests, it cannot hold a socket. Give [`connectSocket()`](/guides/websockets#the-browser) the API's own address, and list the site in the API's CORS origins.
- **`/health`, `/ready`, `/metrics` and `/heap`** answer `404` there: they are for your platform, not for visitors. So do `/docs` (open the API reference on the API's own address) and `/internal/*` (routes your services call each other on).
- **Private answers are not cached.** An answer to a request that carried a cookie or `Authorization` gets `Cache-Control: no-store` unless the API set a `Cache-Control` of its own, so a CDN rule on `/api/*` cannot hand one member's data to the next visitor.

Server-Sent Events, uploads, downloads and redirects do work.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `502 API_UNREACHABLE` | The API is not running, or `API_URL` is wrong | The site's log names the address it tried |
| `the address of the API is not known` | `API_URL` is not set in production | Set it on the server that runs the site |
| `Invalid origin` from Better Auth | `BETTER_AUTH_URL` is the API's address | Set it to the site's |
| `403 CSRF_REJECTED` | A proxy between the site and the API replaces `X-Forwarded-Host` | Add the site to `cors.origins` or `csrf.origins` |
| `403 CSRF_REJECTED` behind a proxy in front of the site | The proxy changes `Host` and puts the public one in `X-Forwarded-Host`, which the site takes only from a proxy it trusts | Set `TRUST_PROXY` on the site, or add the site to `cors.origins` |
| `429` for everyone at once | `TRUST_PROXY` is not set on the API, or the site does not know the visitor's address | See [Go to production](#go-to-production) |
| Logged in, but the server renders as a guest | The page uses a client without the request | Use `apiFor(request)`, or `api` with `request` set |
| A new route is missing in the editor | `tmn dev` is not running | `tmn client` |

## Related

- [API reference](/guides/api-reference): the OpenAPI document, for clients in other languages
- [Security](/guides/security)
- [Realtime](/guides/realtime)
