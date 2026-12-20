---
'temenos': patch
---

Faster requests on routes with a number, integer, boolean or date in their params, query, headers or body: Elysia's `t.Numeric()`, `t.Integer()`, `t.BooleanString()`, `t.Date()` and the other string-coercing types carried a `default` only for an error message, which made Elysia apply schema defaults on every request. Temenos drops that filler default (a default the app gives is kept), so `GET /books/:id` serves about 30% more requests a second and a POST with an integer field about 60% more. WebSocket message bodies are checked with a compiled schema. No behaviour changes (ADR-141).
