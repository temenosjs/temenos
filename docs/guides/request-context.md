# Read the current user anywhere

Services in Temenos are plain objects and never take a request parameter. The logged-in user,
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

## Defaults

| Behavior | Default | How to change |
|---|---|---|
| Request id | taken from a valid incoming `x-request-id` header, otherwise generated | send your own header |
| Response header | `x-request-id` on every response, errors included | none |
| Unsafe incoming ids (spaces, over 128 characters) | replaced by a generated id | none |

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `... was called outside a request or job run` | Code that needs the context ran with no request, for example from a script | Call it from a handler or job, or wrap it in `runWithContext()` in scripts and tests |

## Related

- Authentication (the `Auth` contract, roles)

- Errors and the `requestId` field in error bodies
- Logging (every log line carries the request id)
