# Request lifecycle

What happens between a request arriving and the response leaving, in the order it happens. Knowing it tells you where a check runs and why an error has the status it has.

## The path of a request

```
request
  │  request id and context created (x-request-id, user, tenant, transaction)
  │  timeout started
  │  security headers, CORS, body size limit
  │  rate limit, idempotency key
  ▼
login        who is the user?              → 401 UNAUTHORIZED
role         may they call this route?     → 403 FORBIDDEN
validation   params, query, body           → 400 VALIDATION_FAILED
  ▼
handler      reads the request, calls the service
service      your rules; may throw an exception or a typed error
  ▼
response     checked against `response`, headers added (cache, ETag, request id)
  │
error?       any exception becomes the standard error body
log          one line with request id, user, route, status, duration
```

Login comes before role, and role before validation. An anonymous request with an invalid body gets `401`, not `400`; a member who may not call the route gets `403`; only a caller who is allowed sees validation errors. That way a stranger learns nothing about the shape of a protected route.

## Where each part lives

| Step | What decides it | Learn more |
|---|---|---|
| Request id and context | Always on | [Read the current user anywhere](/guides/request-context) |
| Security headers, CORS, body limit | `createApp` defaults | [Security](/guides/security), [Limits](/guides/limits) |
| Rate limit, idempotency | Defaults, and the `rateLimit` and `idempotent` route options | [Rate limiting](/guides/rate-limiting), [Idempotency](/guides/idempotency) |
| Login and role | The auth plugin, `public` and `role` route options | [Authentication](/guides/auth) |
| Validation | The `params`, `query` and `body` schemas of the route | [Validation](/guides/validation) |
| Handler and service | Your code | [Routes](/guides/routes), [Services](/guides/services) |
| Error body | The exception or the `errors()` code that was thrown | [Errors](/guides/errors) |
| Timeout | `timeout` route option, a default for all | [Routes](/guides/routes) |

## What an error looks like at each step

| Step | Status | Code |
|---|---|---|
| No login | 401 | `UNAUTHORIZED` |
| Role missing | 403 | `FORBIDDEN` |
| Schema mismatch | 400 | `VALIDATION_FAILED` (with a `fields` list) |
| Your code throws `NotFoundException` | 404 | `NOT_FOUND` |
| Your code throws a typed error | its status | its code, for example `LIMIT_REACHED` |
| Unexpected exception | 500 | `INTERNAL_SERVER_ERROR`, the details go to the log and the error tracker, not the client |

Every error body carries the `requestId`, so a report from a user leads straight to one log line.

## Related

- [Errors](/guides/errors)
- [Transactions and context](/guides/concepts-context)
- [Operations](/guides/operations) (health, readiness, metrics)
