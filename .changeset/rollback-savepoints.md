---
'temenos': patch
---

Rollback tests: each request sent with `t.client` or `t.request()` runs in a savepoint of the test transaction, so a request whose SQL statement fails (a unique column, a foreign key) undoes only its own writes instead of breaking every request after it in the same test.
