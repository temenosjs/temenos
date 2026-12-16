# Microservices: a workspace and typed calls between services

Start with one app and clean modules. When a module needs its own scaling, team or release pace,
it can become a **service**: a normal Temenos app that other services call with a typed client.
This page covers the first part of microservices support: the workspace, calls between services,
service tokens and internal routes. Messaging between services (events and commands over a
broker) comes in a later 1.x release.

## The workspace

A system is one repository with a folder per service and a `temenos.workspace.ts` at its root:

```ts include=snippets/microservices/workspace.ts#workspace
```

Each service is a whole Temenos app with its own `package.json`. A service package exports its
source, so others can import its `App` type without a build step:

```json
{ "name": "@library/catalog", "exports": { ".": "./src/app.ts" } }
```

`defineWorkspace` checks the file: service names are lowercase words joined by `-`, every service
has its own folder inside the workspace and its own port. `broker` (`'postgres'` by default, or
`'nats'`) is read by the messaging support that comes later.

Start one with the CLI: `tmn new system library-system`, then `tmn gen service catalog` for each
service, `bun install` at the root, and `tmn dev --all` to run them all with one log. See
[the CLI guide](./cli.md#a-system-of-services-tmn-new-system-tmn-gen-service-tmn-dev-all-tmn-doctor-system).

## A service is an app with a name

```ts include=snippets/microservices/catalog.ts#app
```

`service: { name }` is the app's identity: the calls it makes are signed with it, and the calls it
takes must be meant for it. Without the option, the `SERVICE_NAME` environment variable is used.

## Calling another service

Make one client per service in a shared file, typed with the other service's `App`:

```ts include=snippets/microservices/loans.ts#client
```

Then call its routes the way a test does. The data, the inputs and the other service's own error
codes are typed:

```ts include=snippets/microservices/loans.ts#call
```

Narrow the error by `status` first: `error.status === 404` gives `error.value.code` as exactly the
callee's `'NOT_FOUND'`.

### Where the other service is

| In order | Used when |
|---|---|
| `service('catalog', { url })` | Given |
| `CATALOG_URL` | Set (`<NAME>_URL`, with `-` as `_`) |
| `http://localhost:<port>` from `temenos.workspace.ts` | `NODE_ENV` is not `production` and the app runs inside the workspace |

With `NODE_ENV=production`, the app checks at `listen()` that every client has an address and
refuses to start otherwise, naming the variable to set. Elsewhere the first call to a service
without an address fails with that message.

### What every call does

| | Default | Option |
|---|---|---|
| Timeout per try | `'3s'` | `timeout` |
| Retries | `GET`, `HEAD`, `PUT`, `DELETE`; `POST`/`PATCH` only with an `Idempotency-Key` header; on a network failure, a timeout, `408`, `429`, `502`, `503`, `504`; 3 tries | `retry` (`false` or `{ attempts, delay, maxDelay }`) |
| Circuit breaker | Opens after 5 failures in 30 s, for 15 s. A `4xx` answer is not a failure | `breaker` (`false` or `{ failures, within, resetAfter }`) |
| Bulkhead | At most 100 calls in flight from this process | `bulkhead` |
| Forwarded | `x-request-id`, the trace (`traceparent`), a service token with the current user | |

The breaker and the bulkhead belong to the client, which is why each service gets one shared
client.

### When there is no answer

A call that gets no answer still returns a typed error with the standard error body, so one
`if (error)` handles everything:

| `error.status` | `error.value.code` | When |
|---|---|---|
| `504` | `SERVICE_TIMEOUT` | No answer within the timeout, after the retries |
| `503` | `SERVICE_UNAVAILABLE` | The service could not be reached |
| `503` | `CIRCUIT_OPEN` | Too many recent failures; the call was not made |
| `503` | `SERVICE_BUSY` | 100 calls already in flight |

`throw error` from a handler answers the end client `503 SERVICE_UNAVAILABLE` when the other
service failed or did not answer, and `502 BAD_GATEWAY` when it refused the request (a `4xx`):

```json
{
  "statusCode": 503,
  "error": "Service Unavailable",
  "message": "The 'catalog' service is unavailable",
  "code": "SERVICE_UNAVAILABLE",
  "requestId": "9b2c0d7e5a1f4e3c"
}
```

## Service tokens

Every call carries a short-lived token in `x-service-token`, signed with the system's shared
secret. It names the caller, the service it is for and the user the caller acts for.

| Variable | Meaning |
|---|---|
| `SERVICE_SECRET` | One long random secret shared by every service of the system (at least 32 characters; `openssl rand -base64 32`) |
| `SERVICE_SECRET_PREVIOUS` | Secrets still accepted while you rotate, comma-separated. Set the new `SERVICE_SECRET` everywhere, then drop the old one |
| `SERVICE_NAME` | The app's name when `createApp({ service })` is not given |

The service that gets the call checks the signature, the time (a token lives 60 seconds) and that
the token is for it. A call with a token that fails any check is refused with
`401 INVALID_SERVICE_TOKEN`. A valid token's user becomes the request's `user`, on every route,
as if they had logged in to this service. `callerService()` from `temenos/services` names the
calling service.

## Internal routes

Routes that only other services may call go in a module with `internal: true`:

```ts include=snippets/microservices/catalog.ts#callee
```

- A call without a valid service token is refused with `401 SERVICE_TOKEN_REQUIRED`.
- No login is needed; `user` is the user the calling service acts for, or `null`.
- They are left out of the API reference, and `tmn routes` shows their access as `internal`.
- A module cannot be both `public` and `internal`.

## Testing

`test/` of the calling service can start the other service in the same process and point the
client at it with `<NAME>_URL`, or answer the address from a small `Bun.serve`. Set
`SERVICE_SECRET` in the test environment so calls carry tokens.
