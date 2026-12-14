---
'temenos': patch
'@temenosjs/jwt': patch
---

A request body sent in chunks (no `Content-Length`) is now stopped by the server at twice the app's largest body limit, instead of only at Bun's 128 MB default. `@temenosjs/jwt` accepts only `HS256` (or a key pair's algorithms with `jwks`) and requires an `exp` claim.
