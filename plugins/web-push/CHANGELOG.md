# @temenosjs/web-push

## 1.1.0

### Minor Changes

- c611d13: Notifications: one `notify(user, LoanDue, data)` shows it in the app, emails it, texts it and pushes it to the person's devices, following what each person chose (ADR-159).
  
  - `defineNotification()` says what it is and where it goes; `notifications({ types, users })` turns it on and adds the routes for a bell icon, a live stream, a settings page and push devices.
  - `notify(..., { key })` sends it once per person, however often the code runs. Inside `transaction()` it is dropped on a rollback. Each email, text and push is retried on its own.
  - `@temenosjs/drizzle`: `notificationTables()` for the schema and `drizzle(db, { notifications: schema })`, for Postgres, MySQL and SQLite. Needs a migration when you use it.
  - New plugins: `@temenosjs/web-push` (browsers; no account) and `@temenosjs/fcm` (iOS, Android and browsers through Firebase), behind a new `Push` contract.
  - Tests: `t.push.sent`.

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
