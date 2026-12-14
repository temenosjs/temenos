---
'@temenosjs/drizzle': minor
---

The database provider now offers `tryLock(key, work)`, a Postgres advisory lock held while `work` runs,
used by `cron` to run each occurrence on one instance.
