---
'temenos': minor
---

`createApp()` now trims text before validation (opt out with `trim: false` or `secret: true`) and answers invalid requests with a `400` `VALIDATION_FAILED` body that lists every failing field with a readable message.
