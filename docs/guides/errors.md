# Errors

Throw an exception from any handler or service. Temenos JS turns it into the same JSON body every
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

<div class="status-grid">
<div class="status-group">
<p class="status-head">Client errors <span>4xx</span></p>
<ul>
<li><span class="status-code">400</span><code>BadRequestException</code></li>
<li><span class="status-code">401</span><code>UnauthorizedException</code></li>
<li><span class="status-code">403</span><code>ForbiddenException</code></li>
<li><span class="status-code">404</span><code>NotFoundException</code></li>
<li><span class="status-code">405</span><code>MethodNotAllowedException</code></li>
<li><span class="status-code">406</span><code>NotAcceptableException</code></li>
<li><span class="status-code">408</span><code>RequestTimeoutException</code></li>
<li><span class="status-code">409</span><code>ConflictException</code></li>
<li><span class="status-code">410</span><code>GoneException</code></li>
<li><span class="status-code">412</span><code>PreconditionFailedException</code></li>
<li><span class="status-code">413</span><code>PayloadTooLargeException</code></li>
<li><span class="status-code">415</span><code>UnsupportedMediaTypeException</code></li>
<li><span class="status-code">418</span><code>ImATeapotException</code></li>
<li><span class="status-code">421</span><code>MisdirectedException</code></li>
<li><span class="status-code">422</span><code>UnprocessableEntityException</code></li>
</ul>
</div>
<div class="status-group">
<p class="status-head">Server errors <span>5xx</span></p>
<ul>
<li><span class="status-code">500</span><code>InternalServerErrorException</code></li>
<li><span class="status-code">501</span><code>NotImplementedException</code></li>
<li><span class="status-code">502</span><code>BadGatewayException</code></li>
<li><span class="status-code">503</span><code>ServiceUnavailableException</code></li>
<li><span class="status-code">504</span><code>GatewayTimeoutException</code></li>
<li><span class="status-code">505</span><code>HttpVersionNotSupportedException</code></li>
</ul>
</div>
</div>

All take `(message?, options?)`. The default message is the status text and the `code` is the class
name in upper case (`NOT_FOUND`).

| Option | Sent to the client | What it does |
| --- | --- | --- |
| `cause` | No | The original error, logged with the request |
| `description` | Yes | A longer explanation next to the message |
| `details` | Yes | Extra data, such as `{ max: 3 }` |
| `code` | Yes | Replaces the default code |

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

## What Temenos JS handles for you

| Situation | Response |
|---|---|
| Invalid input | `400` `VALIDATION_FAILED` with `fields` (see Validate requests) |
| Unknown route | `404` `NOT_FOUND` |
| Body that is not valid JSON | `400` `BAD_REQUEST` |
| No `Host` header, an empty or malformed one, or over TLS a host of one or two characters | `400` `INVALID_HOST`, before any route or hook of yours runs |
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
