---
"temenos": minor
"@temenosjs/drizzle": minor
"@temenosjs/web-push": minor
"@temenosjs/fcm": minor
---

Notifications: one `notify(user, LoanDue, data)` shows it in the app, emails it, texts it and pushes it to the person's devices, following what each person chose (ADR-159).

- `defineNotification()` says what it is and where it goes; `notifications({ types, users })` turns it on and adds the routes for a bell icon, a live stream, a settings page and push devices.
- `notify(..., { key })` sends it once per person, however often the code runs. Inside `transaction()` it is dropped on a rollback. Each email, text and push is retried on its own.
- `@temenosjs/drizzle`: `notificationTables()` for the schema and `drizzle(db, { notifications: schema })`, for Postgres, MySQL and SQLite. Needs a migration when you use it.
- New plugins: `@temenosjs/web-push` (browsers; no account) and `@temenosjs/fcm` (iOS, Android and browsers through Firebase), behind a new `Push` contract.
- Tests: `t.push.sent`.
