---
"temenos": patch
---

A cron scheduled more often than every 5 seconds runs on schedule when a database plugin gives it a lock. The lock was kept 5 seconds after each occurrence (to cover clock skew between instances), so a cron set to every second ran about every 6 seconds. The hold now ends shortly before the next occurrence when that comes sooner; each occurrence still runs on one instance, as long as the instances' clocks agree to within the hold.
