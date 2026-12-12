---
'temenos': minor
---

`tmn new --database mysql|sqlite` scaffolds an app for that database (plugin, Drizzle client, drizzle-kit, Better Auth tables, `.env.example`, tests). `tmn add drizzle --database <dialect>`, `tmn gen resource`, `tmn db` (migrate, studio, migration warnings) follow the database the app uses. pg-boss is refused on MySQL and SQLite. `tmn doctor` gains a `database` check that explains what differs on MySQL and SQLite (durable queue, cron lock, SQLite write locking).
