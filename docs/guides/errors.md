# Errors

Throw an exception from any handler or service. Temenos turns it into the same JSON body every
time, with the request id, so clients and logs always agree.

```json
{
  "statusCode": 409,
  "error": "Conflict",
  "message": "You can borrow at most 3 books",
  "code": "LIMIT_REACHED",
  "requestId": "k3j9x0a1",
  "details": { "max": 3 }
}
```

## Built-in exceptions

`BadRequestException` 400, `UnauthorizedException` 401, `ForbiddenException` 403,
`NotFoundException` 404, `MethodNotAllowedException` 405, `NotAcceptableException` 406,
`RequestTimeoutException` 408, `ConflictException` 409, `GoneException` 410,
`PreconditionFailedException` 412, `PayloadTooLargeException` 413,
`UnsupportedMediaTypeException` 415, `ImATeapotException` 418, `MisdirectedException` 421,
`UnprocessableEntityException` 422, `InternalServerErrorException` 500,
`NotImplementedException` 501, `BadGatewayException` 502, `ServiceUnavailableException` 503,
`GatewayTimeoutException` 504, `HttpVersionNotSupportedException` 505.

All take `(message?, options?)`. The default message is the status text and the `code` is the class
name in upper case (`NOT_FOUND`). Options: `cause` (logged, never sent), `description` and
`details` (sent), `code` (replaces the default).

For any other status use `new HttpException(message, status, options?)`; `HttpStatus` names the
numbers (`HttpStatus.CONFLICT`). Only 400 to 599 are accepted.

## Your module's errors

List them once with `errors()`. Each entry is `[status, message]`, and becomes a function that
builds the built-in exception for that status (409 gives a `ConflictException`).

```ts include=snippets/errors/app.ts#errors
```

```ts include=snippets/errors/app.ts#routes
```

`tmn gen error LOAN_OVERDUE --module loans --status 409` adds an entry for you, and creates the
`errors({ ... })` the first time.

Codes are `UPPER_SNAKE_CASE`. A third item `{ constraint: 'name' }` ties an entry to a database
constraint (see below).

## Database errors

With the database plugin installed (`app.use(drizzle(db))`), a query that breaks a constraint is not a
`500`. You don't catch anything; the database enforces the rule and the client gets:

| Constraint | Response |
|---|---|
| Unique | `409` `DUPLICATE`, `field` names the column (`"A record with this email already exists"`) |
| Foreign key, the referenced row is missing | `409` `REFERENCE_ERROR`, `field` (`"memberId refers to a record that does not exist"`) |
| Foreign key, deleting a row others still use | `409` `REFERENCE_ERROR` (`"This record is still used by other records"`) |
| Not null | `400` `BAD_REQUEST`, `field` (`"name is required"`) |
| Check | `400` `BAD_REQUEST` (`"A value is not allowed"`) |

```json
{ "statusCode": 409, "error": "Conflict", "message": "A record with this email already exists",
  "code": "DUPLICATE", "requestId": "a1b2c3", "field": "email" }
```

A unique key over several columns lists them in `details.fields` instead of `field`. The body never
contains the values that clashed (they may be personal data) or the constraint and table names.
Fields are the property names of your Drizzle schema when you pass `schema` to `drizzle(...)`, else
the column names.

For a clearer code, name the constraint in your module's `errors()`. That entry is used instead of the
generic mapping, from any route of the app:

```ts include=snippets/errors/database.ts#errors
```

```json
{ "statusCode": 409, "error": "Conflict", "message": "This book is already on loan",
  "code": "ALREADY_BORROWED", "requestId": "a1b2c3" }
```

The `errors()` object must be listed in a module's or route's `errors` option (as above), which also
documents the code in the API reference and types it in the client. These are client errors: they are
not sent to the error tracker. Any other database error is still a `500`.

## Error tracking

Unexpected errors (every `500`, a failed job, a failed event listener) go to the error tracker when
one is installed, with the request id and the user id:

```ts
import { sentry } from '@temenosjs/sentry'

app.use(sentry({ release: env.GIT_SHA })) // SENTRY_DSN; add it first
```

Options: `dsn` (default `SENTRY_DSN`), `environment` (default `NODE_ENV`), `release` (default
`SENTRY_RELEASE`) and `sampleRate`. With no DSN nothing is sent. Client errors (`4xx`) are not
reported. If your process already called `Sentry.init` itself, that setup is kept and the plugin only
reports through it.

## What Temenos handles for you

| Situation | Response |
|---|---|
| Invalid input | `400` `VALIDATION_FAILED` with `fields` (see Validate requests) |
| Unknown route | `404` `NOT_FOUND` |
| Body that is not valid JSON | `400` `BAD_REQUEST` |
| A database statement ran past its timeout, or no connection came free in time | `503` `DATABASE_TIMEOUT` with `Retry-After: 1` (see [Pool size and timeouts](database.md#pool-size-and-timeouts)) |
| Any other error | `500` `INTERNAL_SERVER_ERROR` with a generic message |

An unexpected error is logged in full with the `requestId`, and the client only gets the generic
message. With `NODE_ENV=development` the body also has a `stack` field. A 5xx you throw yourself is
sent as written and logged too.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `HttpException status must be a whole number from 400 to 599` | A success or invalid status was passed | Return the value for success; use 400 to 599 for errors |
| `Error code 'limitReached' must be UPPER_SNAKE_CASE` | Key written in camelCase | Rename it `LIMIT_REACHED` |
| `409 DUPLICATE` where you expected your own code | The constraint name in `errors()` differs from the database's, or the `errors()` object is not in any `errors` option | Use the exact name (Drizzle: the first argument of `unique('…')`); add the object to the module's `errors` |
| A unique violation answers `500` | No database plugin, or a driver that does not report the SQLSTATE | `app.use(drizzle(db))` |
| The client sees `Internal server error` | A plain `Error` was thrown | Throw an exception with the right status, or find the cause by `requestId` in the logs |

## Related

- Validate requests
- Request context (`requestId`)
- [Translated error messages](./i18n.md)
