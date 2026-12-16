---
'temenos': patch
---

`tmn routes` now lists an error status that has more than one code (two `409` entries in one `errors()`), as `409 NO_COPY_LEFT|LIMIT_REACHED`. It was left out before.

A `cron()` now runs in every `testApp()` of the same app. Before, a second `testApp(app)` in the same test run had no handler for it, and `t.queue.run('<cron name>')` threw `No handler is registered`.
