---
'temenos': patch
---

A handler that returns a `Response` now keeps its own status. The response defaults were rewriting
any POST answering `200` into `201`, which broke mounted third-party handlers — Better Auth's
sign-up returned `201` and its own SDK expects `200`. The same applies to a `DELETE` that answers
with a body.
