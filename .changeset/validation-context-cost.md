---
'temenos': patch
---

The validation error handler no longer rest-spreads the request context into a call, which made
Elysia build the full context — cookie jar included — on every request of every route. Cuts about
0.9 µs per request: the validation layer falls from +1.75 µs to +0.36 µs over plain Elysia, and the
whole framework from about 4.7 µs to 3.9 µs. No behaviour change.
