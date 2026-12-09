---
'temenos': minor
---

Add `HttpException`, the 21 built-in exceptions, `HttpStatus` and `errors()`. `createApp()` now renders every error in one JSON shape with the request id, maps Elysia's own errors, and answers unexpected errors with a safe 500.
