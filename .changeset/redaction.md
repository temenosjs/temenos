---
'temenos': patch
---

Redaction: credential names match however they are written (`x-api-key`, `access_token`, `Set-Cookie`), error reports sent to the error tracker have secret values and database row values removed, and route parameters named like credentials are hidden in the request log line.
