---
'temenos': minor
---

`createApp()` now serves the API reference at `/docs` (document at `/docs/json`) with module tags, the bearer security scheme, automatic error responses (400/401/403/404/500 and your `errors`) and Zod support. On by default, off when `NODE_ENV` is `production` unless `docs.enabled` is set.
