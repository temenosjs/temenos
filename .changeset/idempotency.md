---
'temenos': minor
---

`Idempotency-Key`: a POST that carries the header runs once per key (replay, 422 on another body, 409 while running), through the cache provider. The `idempotent` route option opts a POST out or adds another method.
