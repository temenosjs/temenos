---
'temenos': patch
---

A new app (and a new plugin) lists `@elysiajs/eden` as a dev dependency, which `temenos/testing` needs and the generated tests failed without. In a `testApp(app, { database: 'rollback' })` test, jobs run with `t.queue.run()` and event listeners now join the test's transaction like requests do: they see the rows the test wrote, and what they write is rolled back instead of committed.
