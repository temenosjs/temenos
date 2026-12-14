---
'@temenosjs/drizzle': minor
---

New `filesTable()` and `drizzle(db, { files })`: every stored file gets a row (key, size, type, owner,
`pii`), and files that were stored but never kept (a rolled-back transaction) are deleted after 24
hours by an hourly `files-cleanup` cron.
