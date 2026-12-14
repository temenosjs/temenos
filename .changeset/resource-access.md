---
'@temenosjs/drizzle': patch
---

`resource()` now refuses an `{ owner }` column the table does not have when the app starts, for
every operation, instead of answering the first list request with a 500.
