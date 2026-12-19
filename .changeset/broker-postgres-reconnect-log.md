---
"@temenosjs/broker-postgres": minor
---

When Postgres restarts, the broker now logs it through the app's logger as JSON (`broker lost its connection to Postgres; reconnecting`, then `broker reconnected to Postgres` with `downMs`) instead of Bun's plain-text `bun:sql LISTEN ... failed, retrying` line. New optional `logger` setting of `postgresBroker()` and the `BrokerLog` type.
