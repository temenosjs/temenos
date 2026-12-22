---
"temenos": minor
"@temenosjs/webhooks": minor
---

Outgoing webhooks (ADR-157): let your customers receive your app's events at their own address.

- New plugin `@temenosjs/webhooks` (`tmn add webhooks`, on Postgres, MySQL and SQLite): `webhooks({ store, events: [LoanCreated] })` sends every `emit` of a listed event to the endpoints of the tenant it happened in. Deliveries are signed as Standard Webhooks, retried ten times over about three days, kept in a log, and never sent to an address inside your network. `webhookRoutes()` lets customers manage endpoints, rotate secrets, read the log and resend.
- New in `temenos`: `currentEvent()` answers `{ id }` in a listener, the same id when the listener is retried, so it can do its work once.
