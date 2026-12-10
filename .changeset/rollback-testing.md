---
'temenos': minor
---

`testApp(app, { database: 'rollback' })` runs a test in one transaction on the real database and
rolls it back in `stop()`. Requests join it automatically; `await t.ready()` opens it early so the
test body — factories, seeds, anything outside a request — joins too. It uses only the `Database`
contract, so it works for any provider.
