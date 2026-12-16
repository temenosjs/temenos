# Routes

`routes(prefix, options?)` creates the routes of one module. It is a normal Elysia instance under
`prefix`, so `.get()`, `.post()` and the rest work as usual, with a few extra route options.

```ts include=snippets/routes/loans.ts#module
```

Mount it in your app with `.use()` and export the app's type for typed clients:

```ts include=snippets/routes/loans.ts#app
```

`tmn gen module loans` writes the routes file with its three neighbours and adds the `.use()` to
`src/app.ts`, so a new module is mounted from the start.

## Login is required by default

Every route answers `401` unless the user is logged in. Mark a route `public: true` to open it. In
a public handler `user` is `undefined` at run time; call `currentUser()` to get the optional logged-in user. The compiler agrees: `user` is `undefined` in a `routes(prefix, { public: true })` module and `never` on a route marked `public: true`, so using it is an error either way.
`routes('/x', { public: true })` opens the whole module.

The login check runs before the body is validated, so an anonymous caller learns nothing about your
schemas.

## Route options

| Option | Meaning |
|---|---|
| `public: true` | No login required |
| `role: 'admin'` or `['admin', 'librarian']` | `403` unless the user has one of these roles. Roles come from the user's `role` or `roles` field |
| `errors: LoanError` | Extra errors documented and typed for this route (one `errors()` object or a list) |
| `timeout: '10s'` | `408` when the route runs longer. Default `30s`. The handler keeps running and only the response is cut short, but its open `transaction()` rolls back |
| `cache: { maxAge, vary? }` | `Cache-Control` (`public` for anonymous callers, `private` for logged-in ones), `Vary`, an `ETag` and `304` for a matching `If-None-Match`. GET and HEAD only |

Durations are a number of seconds or a string such as `'500ms'`, `'10s'`, `'5m'`, `'2h'`, `'1d'`.

## Module options

| Option | Meaning |
|---|---|
| `errors` | Errors documented on every route of the module |
| `tag` | OpenAPI tag. Default: the prefix capitalized (`/loans` gives `Loans`) |
| `public` | Make the whole module public |
| `internal` | Only other services of the system may call it, with a service token ([microservices](./microservices.md#internal-routes)). Hidden from the API reference |

With `errors` set, Eden clients see the exact `code` values per status.

To type roles, say what the user looks like once:

```ts
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'librarian' | 'member'
  }
}
```

After that `role: 'cashier'` is a compile error.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Every route answers `401` | No auth plugin installed, or the route is not `public` | Install an auth plugin, or add `public: true` |
| `The route timeout '10 seconds' is not a duration` | Wrong duration format | Use `'10s'` or `10` |
| `user` is `undefined` in a handler | The route (or module) is `public` | Use `currentUser()` or remove `public` |

## Related

- Authentication (the `Auth` contract, `AuthUser`)

- Errors
- Validate requests
