---
'temenos': minor
---

Add `transaction(fn)`: runs `fn` in a transaction of the app's database; `db` (from `database()`) joins it in every service. Nested calls are savepoints and take turns. The `Database` contract's `transaction` now receives the open handle (`fn(tx)`, `outer`). Fix: inside a transaction, `logger`, service proxies and `temenos/time` kept using the request's app.
