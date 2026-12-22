# Column helpers

`@temenosjs/drizzle/columns` holds the columns almost every table ends up needing. They are plain
Drizzle column builders: spread them into a table and write normal Drizzle everywhere else.

```ts
import {
  audited, encrypted, money, softDelete, timestamps, version,
} from '@temenosjs/drizzle/columns'
```

```ts include=snippets/columns/columns.ts#schema
```

| Helper | Adds | Filled by |
|---|---|---|
| `timestamps()` | `createdAt`, `updatedAt` | the database on insert, Drizzle on every update |
| `softDelete()` | `deletedAt` | you, or `resource()`'s `DELETE` |
| `version()` | `version` (starts at 1) | `updateVersioned()` |
| `money(name)` | one `bigint` column | you, in paise |
| `encrypted(name)` | one `text` column | you, in plain text |
| `audited(users)` | `createdBy`, `updatedBy` | the logged-in user |

## `timestamps()`

`createdAt` is set once. `updatedAt` moves on every `db.update(...).set(...)` — you never set it
yourself. Both are `timestamptz`, read back as a `Date` and sent to clients as an ISO string.

## `softDelete()`

Rows are marked, not removed: `deletedAt` is `null` while the row is live.

`resource()` and `paginate()` hide deleted rows for you, and `resource()`'s `DELETE` sets
`deletedAt` instead of deleting. **Queries you write yourself are not filtered** — Drizzle has no
global filter, so add `notDeleted(table)`:

```ts include=snippets/columns/columns.ts#service
```

`notDeleted()` returns `undefined` for a table without `softDelete()`, so it is always safe to put
inside `and(...)`.

## `version()` and `updateVersioned()`

Optimistic locking, for rows two people may edit at once. The client sends back the `version` it
read; if anyone changed the row in between, the write is refused instead of overwriting them:

```json
{ "statusCode": 409, "error": "Conflict", "code": "STALE_VERSION",
  "message": "This record was changed by someone else. Reload it and try again." }
```

`updateVersioned(table, row, changes)` raises `version` by one and returns the new row. It uses the
database of your `drizzle(db)` plugin and joins an open `transaction()`. A last argument `{ audit: true }` also
writes an [audit entry](audit-log.md). A row that was **deleted**
meanwhile gives the same `409 STALE_VERSION`.

## `money(name)`

A whole number of the smallest unit — paise, not rupees — so `₹12.50` is `1250`. It matches `Money`,
`rupees()` and `formatMoney()` from `temenos/schemas`, and holds amounts far past `integer`'s ceiling.

```ts
await db.insert(fines).values({ amount: rupees(12.5) }) // 1250
```

## `encrypted(name)`

Plain text in your code, AES-256-GCM ciphertext in the database. Every write uses a fresh IV, so the
same value never looks the same twice, and a value changed in the database is refused when read.

The key is `ENCRYPTION_KEY` (32 bytes, base64 or hex). Generate one with `openssl rand -base64 32`
and keep it out of the repository. To rotate it, see [Hashing and encryption](crypto.md).

**Encrypted columns cannot be searched, sorted, indexed or compared in SQL.** Encrypt the fields
that need protecting, not the ones you query by.

## `audited(users)`

Who changed the row, next to `timestamps()`' when. `createdBy` and `updatedBy` reference the id of
the user table you pass, and are filled from the logged-in user. Both are `null` when nobody is
logged in — a job, a seed, a script. The user table's `id` must be text, like `AuthUser['id']`.

These hold the last change only. For the full history (old and new values, when, from which address), use the
[audit log](audit-log.md).

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Deleted rows still show up | A hand-written query | Add `notDeleted(table)` to its `where` |
| `409 STALE_VERSION` every time | Sending a version that was never re-read | Send the `version` from the row you just read |
| `Encryption needs a key` / `not a 32-byte key` | `ENCRYPTION_KEY` missing or the wrong length | `openssl rand -base64 32` |
| `decrypt() cannot read this value` | The row was written without `encrypted()` | Backfill through the app, not SQL |
| `encrypted with key …, which is not configured` | The key was rotated and the old one dropped | Add it to `ENCRYPTION_KEYS_PREVIOUS` |
| `createdBy` is always `null` | No logged-in user where the insert runs | Expected in jobs and seeds |
| `provider(Database)` … `belongs to no app` | `updateVersioned()` called at startup or from a script | Call it from a route handler, a service, or a job |

## Related

- List routes (`fromTable`, `listQuery`, `paginate`)
- Database (`database()`, `transaction()`)
- Errors
- Common schemas (`Money`, `rupees`, `formatMoney`)
