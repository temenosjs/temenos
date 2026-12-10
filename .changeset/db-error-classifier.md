---
'temenos': minor
---

Database constraint violations answer `409 DUPLICATE` (with `field`), `409 REFERENCE_ERROR` or `400 BAD_REQUEST` instead of a 500, and an `errors()` entry with `{ constraint }` is used instead when one names the constraint. New optional `classify` on the `Database` contract and the `DatabaseViolation` type.
