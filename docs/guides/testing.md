# Test your routes

`temenos/testing` runs your app in-process with fake mail, SMS, storage, cache and queue, and a
typed client, so a test reads like a user story and sends nothing real.

## Quick start

```ts include=snippets/testing/loans.ts#app
```

```ts include=snippets/testing/loans.test.ts#test
```

`@elysiajs/eden` must be installed (the typed client uses it): `bun add -d @elysiajs/eden`.

## What you get

| | |
|---|---|
| `testApp(app, { overrides? })` | wraps an app made by `createApp()` |
| `testModule(routes, { user?, overrides? })` | the same for one `routes()` module, no full app needed |
| `t.client` | typed client, nobody logged in (or the `user` given to `testModule`) |
| `t.as(user)` | typed client logged in as `'member-1'` or `{ id, role }` (no real login) |
| `t.request(path, init?)` | a raw request; add `user` to log in; returns a `Response` |
| `t.mail.sent`, `t.sms.sent` | messages that would have been sent |
| `t.storage.files` | stored files by key |
| `t.cache` | an in-memory cache (`get`, `set` with ttl, `delete`) |
| `t.queue.scheduled(job)` | jobs added for that name; `t.queue.run(job)` runs their handler now |
| `t.stop()` | stops plugins that started on the first request (call it in `afterAll`) |

Each `testApp()` has its own fakes. A fake replaces a real provider plugin too, so tests never send
real email even if the app installs a mail plugin.

## Replace a provider

```ts
const t = testApp(app, { overrides: [[Mail, myMailStub]] })
```

The stub is checked against the `Mail` contract by the type checker.

## Tests against the real database

`database: 'rollback'` runs the whole test in one transaction and rolls it back when the test app
stops, so tests never see each other's rows and nothing has to be cleaned up.

```ts include=snippets/testing-db/db.test.ts#test
```

**Call `await t.ready()` before any fixture.** Requests join the transaction on their own; `ready()`
opens it early and joins the test body too, so factories and seeds are rolled back with everything
else. Without it a factory called before the first request commits for real — and nothing warns you.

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
