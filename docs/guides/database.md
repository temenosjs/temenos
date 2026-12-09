# Use your database

`database()` wraps your Drizzle client once. After that you import `db` anywhere and write normal
Drizzle. When your code runs inside a transaction (the next feature, `transaction()`), `db` uses it
automatically, so services never pass a transaction around.

## Quick start

```ts include=snippets/database/db.ts#db
```

`db` has exactly the type of the Drizzle client: `db.select()`, `db.insert()`, relations, raw `sql`,
and `db.transaction()` all work and are fully typed.

## How it behaves

| Where the code runs | `db` uses |
|---|---|
| Outside a transaction | your client |
| Inside a transaction | that transaction (same connection, same snapshot) |
| `db.transaction(...)` inside a transaction | a savepoint, so an inner failure can roll back alone |

Each request or job has its own transaction scope: two requests running at once never share one.
If your app has two databases, wrap each; a transaction of one is never used by the other.
Wrapping an already wrapped client returns it unchanged.

## Test it against Postgres

```bash
docker compose up -d postgres   # Postgres 17 on localhost:54329
```

Tests read `TEST_DATABASE_URL` (default `postgres://temenos:temenos@localhost:54329/temenos_test`) and
skip, with a message, when it is not reachable.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Writes are not rolled back | Used the raw Drizzle client instead of `db` | Import the wrapped `db` everywhere |
| Type of `db` differs from Drizzle's | Wrapped a different object than `drizzle(...)` | Pass the result of `drizzle(...)` straight in |

## Related

- Transactions (`transaction()`)
- Testing (`temenos/testing`)
