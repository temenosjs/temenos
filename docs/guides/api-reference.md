# API reference

`createApp()` serves an interactive API reference and the OpenAPI document that feeds it, built from
your routes. You write no documentation by hand.

```ts include=snippets/api-reference/app.ts#app
```

| URL | What |
|---|---|
| `/docs` | The interactive reference |
| `/docs/json` | The OpenAPI document (give it to code generators) |

Change the address with `docs.path`, the title and version with `docs.title` and `docs.version`.

## On by default, off in production

The reference is served unless `NODE_ENV` is `production`. To publish it in production set
`docs: { enabled: true }`; to turn it off everywhere set `docs: { enabled: false }`.

## What is documented for you

| Source | Result |
|---|---|
| `routes()` tag | `tags` on every route (default: the prefix, capitalized) |
| Login required | The `bearerAuth` security scheme on the route, plus a `401` response. `public: true` routes have none |
| `role` | `403` response and an `x-roles` entry naming the roles |
| `body`, `query` or `params` schema | `400` `VALIDATION_FAILED` with its `fields` list |
| A `:param` in the path | `404` |
| Module or route `errors` | Those statuses, with the exact `code` values |
| `.get('/')` under a `routes('/books')` prefix | The path `/books`, as clients call it and `tmn routes` shows it (no trailing slash) |
| Every route | `500` |
| Fields marked `pii: true` | Kept as `pii: true` in the schema |

Zod schemas are documented too (dates as ISO strings). Zod is optional: install it only if you use it.

## Hide a route

```ts
.get('/internal', () => 'x', { detail: { hide: true } })
```

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `/docs` answers `404` | `NODE_ENV=production`, or `docs.enabled: false` | Set `docs: { enabled: true }` |
| A route is missing from the reference | It is hidden or not mounted | Check `detail.hide` and `.use()` |
| Routes added with plain Elysia show no security | Only `routes()` modules require login | Use `routes()` for API modules |
| `Cannot find package 'zod'` while opening the reference | A Zod schema is used but Zod is not installed | `bun add zod` |

## Related

- Routes
- Errors
