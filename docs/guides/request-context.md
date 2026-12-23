# Read the current user anywhere

Services in Temenos JS are plain objects and never take a request parameter. The logged-in user,
the request id, the tenant and the active transaction travel with the request instead, so any
function you call from a handler can read them.

## Quick start

Tell TypeScript what your users look like once, then call `currentUser()`:

```ts include=snippets/request-context/current-user.ts#augment
```

```ts include=snippets/request-context/current-user.ts#usage
```

`currentUser()` returns `null` when nobody is logged in, and also outside a request (a script, or
a job without a user). In a handler of a route that requires login, use the `user` argument
instead: it is typed as non-null there.

## The request id and client address

`currentRequest()` answers `{ id, ip }` for the request being handled. (To keep a history of changes, use the
[audit log](audit-log.md), which fills both in for you.)

```ts include=snippets/request-context/request-info.ts#audit
```

`id` is the request id: the same one on every log line of the request, in the `x-request-id` response
header and in the `requestId` of error bodies. `ip` is the client's address, read the way the rate limit
reads it: behind a load balancer set `createApp({ security: { trustProxy: 1 } })` (one per proxy in front
of the app), or every request shows the proxy's address. A job or listener has an id of its own and
`ip: null`; outside any request or job `currentRequest()` is `null`.

## Scripts, tests and your own schedulers

Code that runs outside a request (a one-off script, a test that calls a service directly, a scheduler
of your own) has no context, so `transaction()`, `cache`, `mail` and the like say they were called
outside a request. Run it with `runWithContext(app, fn)`:

```ts include=snippets/request-context/request-info.ts#script
```

Inside, everything works as it does in a job: the app's plugins start first if nothing started them,
and the options set the user (`user`), the tenant (`tenantId`) and the id on its log lines
(`requestId`). If a plugin cannot start, its error is thrown and `fn` does not run. The app does not listen,
and its crons and job workers do not start. It resolves with
what `fn` returns. In a test, pass the object `testApp()` returned to use the test's fakes and its
rollback transaction. A script whose database client keeps a pool open ends with `process.exit(0)`.

## Defaults

| Behavior | Default | How to change |
|---|---|---|
| Request id | taken from a valid incoming `x-request-id` header, otherwise generated | send your own header |
| Response header | `x-request-id` on every response, errors included | none |
| `currentRequest().ip` | the connection's address | `security.trustProxy` (the number of proxies in front) |
| Unsafe incoming ids (spaces, over 128 characters) | replaced by a generated id | none |

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `... was called outside a request or job run` | Code that needs the context ran with no request, for example from a script | Call it from a handler or job, or wrap it in `runWithContext(app, fn)` in scripts and tests |

## Related

- Authentication (the `Auth` contract, roles)

- Errors and the `requestId` field in error bodies
- Logging (every log line carries the request id)
