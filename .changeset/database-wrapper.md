---
'temenos': minor
---

Add `database(client)`: wraps your Drizzle client so it uses the open transaction automatically (savepoints for nested `db.transaction`), per request and per database.
