---
'temenos': minor
---

Connect a site to your API with one command (ADR-181). `tmn client ../web` finds the kit (Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart or Vite) and writes a typed client, an `/api` route that keeps login cookies first-party with no CORS to set up, and the types of every route in one file that imports nothing. `tmn dev` keeps that file current, `tmn client --check` checks it in CI, and `tmn client --out <file>` writes it for a site in another repository.

New entry point `temenos/frontend`: `apiClient()`, `apiProxy()`, `unwrap()`, `ApiError` and `isApiError()`.

The CSRF check also accepts a request from the site named by `X-Forwarded-Host`, so a site behind a proxy need not be listed. `SystemApp` keeps the typed routes of a service that also has a wildcard route, such as Better Auth's.
