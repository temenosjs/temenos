# Security defaults

`createApp()` turns on the browser-facing protections an API needs. Nothing to install; each can
be tuned in `security`.

```ts include=snippets/security/security.ts#app
```

## Headers

Every response — successes, errors, `404`s and a mounted handler's own `Response` — carries:

| Header | Value |
|---|---|
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `no-referrer` |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` (not on the API reference, which needs scripts) |
| `Strict-Transport-Security` | one year, only when `NODE_ENV` is `production` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` (`cross-origin` on files served from `/_storage`) |
| `Origin-Agent-Cluster` | `?1` |
| `X-DNS-Prefetch-Control` | `off` |
| `X-Permitted-Cross-Domain-Policies` | `none` |
| `X-XSS-Protection` | `0` (turns off the old browser filter, which caused more leaks than it stopped) |

`headers: { 'x-frame-options': 'SAMEORIGIN' }` overrides one, `{ 'referrer-policy': false }` drops
one, `headers: false` sends none of them. A header a route sets on its own `Response` wins over
these.

`Cross-Origin-Resource-Policy` does not affect your frontend calling the API with `fetch()` from a
`cors` origin. It stops other sites from embedding a response with `<img>`, `<script>` or
`<video>`. If a route serves images or media that a page on another origin shows directly, set
`'cross-origin-resource-policy': 'cross-origin'` on that route's `Response`, or `'same-site'` for
the whole app when the frontend is on a sibling subdomain.

## CORS

A site that calls the API through its own `/api` route ([Connect a site](/guides/frontend)) needs none
of this.

Without `cors`, no CORS headers are sent: browsers allow only the API's own origin. Pass the
origins your frontends run on (normally `env.CORS_ORIGINS`):

- `origins` are origins only — `https://app.example.com`, no path. A trailing `/` is fine.
- A preflight (`OPTIONS`) is answered before routing, so it needs no login.
- Errors carry the CORS headers too, so the browser can read a `401`.
- `credentials: true` lets browsers send cookies. **In production, `'*'` together with
  `credentials: true` stops the app from starting**: it would let any website act as your user.
  Elsewhere the caller's origin is echoed back, since browsers refuse a literal `*` with cookies.

## CSRF

When the auth provider keeps the session in a cookie (`cookieBased`, as Better Auth does), a
state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) that carries a cookie must come from an
allowed origin, or it is refused `403 CSRF_REJECTED`. Allowed: the API's own origin and the
`cors` origins; `csrf: { origins }` replaces that list.

The API's own origin is the one in `Host`, and the one in `X-Forwarded-Host` when a proxy or a
site's `/api` route ([Connect a site](/guides/frontend)) passes the request on. A page of another
site cannot send that header without your CORS settings allowing it, and the site's `/api` route
writes it itself: it takes a visitor's own `X-Forwarded-Host` only from a proxy it trusts
(`TRUST_PROXY` on the site). The header is never believed on a request the browser marks as coming
from another origin (`Sec-Fetch-Site` other than `same-origin`): that page must be in the list.

The scheme counts too. An origin that is not `http` or `https` is never the API's own, and an
`http` origin is refused when the API knows the site is served over TLS: it serves TLS itself, or
the proxy it trusts (`TRUST_PROXY`) says `X-Forwarded-Proto: https`.

- Judged on `Origin`, else `Referer`. With neither, the request passes unless the browser marks it
  `Sec-Fetch-Site: cross-site` or `same-site`.
- Requests without a cookie, safe methods (`GET`, `HEAD`, `OPTIONS`), and bearer-token providers
  such as `@temenosjs/jwt` are never checked.
- A route a server calls on its own, such as a webhook, opts out with `csrf: false`; the whole app
  with `security: { csrf: false }`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Browser: "blocked by CORS policy" | The frontend's origin is not in `cors.origins` | Add it, with scheme and port |
| `'…' is not an origin` at startup | A path in an origin | Use `https://host[:port]` only |
| App will not start in production | `'*'` with `credentials: true` | List the origins |
| `403 CSRF_REJECTED` from your own frontend | Its origin is not in `cors.origins` or `csrf.origins` | Add it |
| An `<img>` from the API is broken on the frontend (`ERR_BLOCKED_BY_RESPONSE`) | `Cross-Origin-Resource-Policy: same-origin` | `cross-origin` on that route's `Response`, or `headers: { 'cross-origin-resource-policy': 'same-site' }` |
| `403 CSRF_REJECTED` on a webhook | A cookie rode along | `csrf: false` on that route |
