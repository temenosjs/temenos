# Test your routes

`temenos/testing` runs your app in-process with fake mail, SMS, storage, cache and queue, and a
typed client, so a test reads like a user story and sends nothing real.

## Quick start

```ts include=snippets/testing/loans.ts#app
```

```ts include=snippets/testing/loans.test.ts#test
```

`@elysiajs/eden` must be installed (the typed client uses it); `tmn new` adds it to a new app. Elsewhere: `bun add -d @elysiajs/eden`.

## What you get

| | |
|---|---|
| `testApp(app, { overrides? })` | wraps an app made by `createApp()` |
| `testModule(routes, { user?, overrides? })` | the same for one `routes()` module, no full app needed |
| `t.client` | typed client, nobody logged in (or the `user` given to `testModule`) |
| `t.as(user)` | typed client logged in as `'member-1'` or a whole `AuthUser` such as `{ id, role }` (no real login; see below) |
| `t.request(path, init?)` | a raw request: a standard `RequestInit` (`method`, `headers`, `body: JSON.stringify(...)`) plus `user` to log in; returns a `Response` |
| `t.mail.sent`, `t.sms.sent`, `t.push.sent` | messages that would have been sent; a push is `{ device, message }` |
| `t.storage.files` | stored files by key |
| `t.cache` | an in-memory cache (`get`, `set` with ttl, `delete`) |
| `t.queue.scheduled(job)` | jobs added for that name, each `{ job, payload, options: { at, delay, key } }`; `t.queue.run(job)` runs their handler now |
| `t.serve(port?)` | serves the test app on a real port (any free one by default) and answers `{ url, port }`, for a browser or another process; with `database: 'rollback'` those requests are rolled back too |
| `t.socket(path, { user?, headers? })` | opens a WebSocket to a `.ws()` route, logged in as `user`; `socket.next('channel-name')` waits for a realtime message's data, `socket.next()` for what a handler returned or an `{ error }`, `socket.send(value)`, `socket.close()` (see [WebSocket apps](/guides/websockets#test-it)) |
| `t.stop()` | stops plugins, closes `serve()` and the sockets, and ends the rollback transaction (call it in `afterEach`, so a failed test cannot leave its transaction open). The app can be used again afterwards: another `testApp()`, or `app.listen()` in the same test run, starts its plugins again |

Each `testApp()` has its own fakes. A fake replaces a real provider plugin too, so tests never send
real email even if the app installs a mail plugin.

## Test with the real login

By default a fake login stands in for the app's own, so `t.as(user)` needs no account. To test the real
thing (a Better Auth session cookie, a signed JWT), keep it:

```ts
const t = testApp(app, { auth: 'real' })
const signUp = await t.request('/api/auth/sign-up/email', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'ada@example.com', password: 'a long password', name: 'Ada' }),
})
const cookie = signUp.headers.get('set-cookie') ?? ''
const me = await t.request('/me', { headers: { cookie } })
```

With `auth: 'real'`, `t.as(user)` and `{ user }` throw: they would mean nothing to the real login.

It works with `database: 'rollback'` too: the session the sign-up wrote lives only in the test
transaction, and the next request looks the user up inside that transaction, so the cookie is
accepted and nothing stays behind.

## Replace a provider

```ts
const t = testApp(app, { overrides: [[Mail, myMailStub]] })
```

The stub is checked against the `Mail` contract by the type checker.

## Tests against the real database

`database: 'rollback'` (every database but DynamoDB) runs the whole test in one transaction and rolls it back when the test app
stops, so tests never see each other's rows and nothing has to be cleaned up.

```ts include=snippets/testing-db/db.test.ts#test
```

**Call `await t.ready()` before any fixture.** Requests join the transaction on their own; `ready()`
opens it early and joins the test body too, so factories and seeds are rolled back with everything
else. Without it a factory called before the first request commits for real — and nothing warns you.

**A failed request undoes only itself.** Each request sent with `t.client` or `t.request()` runs in a
savepoint of the test transaction. When one of its SQL statements fails (a unique column, a foreign
key), that request's writes are undone and the test and the requests after it carry on with
everything else. Requests sent at the same time take turns.

**Create the app in the test body.** `testApp()` joins the code that called it to the transaction, and `ready()` joins
the code that awaits it. Inside an `async` helper function that is the helper, not your test, so a query or a job
handler you run from the test would not see the rows the requests made. Call `testApp()` and `await t.ready()` in the
test (or in a plain function that is not `async`) and pass the app to your helpers. Stop it with `t.stop()` after each
test: an app holds a database connection until then, and a suite that never stops them runs the pool dry.

**Over a real port too.** `await t.serve()` answers a URL; requests sent there from a browser, a
Playwright test or another process run in savepoints of the same transaction, and `t.stop()` rolls
them back with the rest.

## Factories

```ts include=snippets/testing-db/db.ts#factory
```

`create(overrides)`, `createMany(count)`, `build()` (no insert) and `reload(row)` (read it again).
The builder gets `seq` (1, 2, 3…), `fake` (deterministic values derived from `seq`, so a failing
test repeats) and `user` (the logged-in user, when there is one). Pass the `db` you wrapped with
`database()` — that is what makes factory rows join the rollback transaction.

## Seeds

```ts include=snippets/testing-db/db.ts#seed
```

Seeds are the data an app needs before it is useful. Write them so running one twice is harmless.

## Good to know

- `t.as({ id, role: 'admin' })` is how you test `role` routes: the role comes from the user object.
- `t.as(user)` and `t.request(path, { user })` take an id string or a full `AuthUser`: every field your `AuthUser`
  declares without `?` must be there. With Better Auth that is `email` and `name` as well as `id` and `role`, so
  write one helper for the test users.

- The typed client (Eden) turns a string that looks like a date or a time in a response into a `Date`,
  although its type says `string`. A `dueOn` sent as `'2026-12-28'` arrives as a `Date`. Compare with
  `new Date(...)`, or read the JSON from `t.request()` when you need the text as sent. A frontend that
  uses Eden gets the same.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `testApp(app) needs an app made by createApp()` | Passed a bare `routes()` module | Use `testModule(routes)` |
| Every call is `401` | Used `t.client` for a login-required route | Use `t.as('member-1')` |
| Fixture rows survive a rollback test | A factory ran before `await t.ready()` | Call `ready()` first |
| `needs a Database provider` | The app under test has no database plugin | `app.use(drizzle(db))` |
| `sorry, too many clients already` | Each test file pools its own connections | Raise `max_connections`, or pass `{ max }` to `new SQL()` |

## Related

- Column helpers, `resource()` and list routes
- Plugins (contracts and providers)
- Services (`mail`, `sms`, `storage`, `cache`)
