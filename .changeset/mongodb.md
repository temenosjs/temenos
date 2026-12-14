---
'@temenosjs/mongodb': minor
'temenos': minor
---

New `@temenosjs/mongodb`: a MongoDB `Db` as the app's database. `database()` from the package adds the open transaction's session to every collection call, so collections made once at the top of a file join `transaction()` (needs a replica set). `409 DUPLICATE` from duplicate-key errors, outbox and files collections, a cron lock document, `/ready`. `tmn add mongodb` sets it up; `tmn db` and `tmn gen resource` say they do not apply.
