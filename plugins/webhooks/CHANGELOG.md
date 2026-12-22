# @temenosjs/webhooks

## 1.1.0

### Minor Changes

- 5fd9193: Outgoing webhooks (ADR-157): let your customers receive your app's events at their own address.
  
  - New plugin `@temenosjs/webhooks` (`tmn add webhooks`, on Postgres, MySQL and SQLite): `webhooks({ store, events: [LoanCreated] })` sends every `emit` of a listed event to the endpoints of the tenant it happened in. Deliveries are signed as Standard Webhooks, retried ten times over about three days, kept in a log, and never sent to an address inside your network. `webhookRoutes()` lets customers manage endpoints, rotate secrets, read the log and resend.
  - New in `temenos`: `currentEvent()` answers `{ id }` in a listener, the same id when the listener is retried, so it can do its work once.

### Patch Changes

- Updated dependencies [2a0c6eb]
- Updated dependencies [3a557f5]
- Updated dependencies [dd3c652]
- Updated dependencies [c611d13]
- Updated dependencies [5fd9193]
- Updated dependencies [08d73dd]
- Updated dependencies [b8d9ba2]
- Updated dependencies [251ea14]
  - temenos@1.13.0
