---
"@temenosjs/bullmq": patch
---

`queue.add` also waits out a short Redis outage when it is called at the moment the connection drops, instead of failing at once with "Stream isn't writeable".
