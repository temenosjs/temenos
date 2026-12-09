---
'temenos': minor
---

Add `logger` (JSON lines with the request id and user id) and the `logger` option of `createApp()` (`level`, `redact`). Every response writes a request line; fields flagged `pii` or `secret` and secret environment values are hidden.
