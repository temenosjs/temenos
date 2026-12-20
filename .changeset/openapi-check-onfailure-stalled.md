---
"temenos": minor
"@temenosjs/bullmq": minor
---

`tmn openapi --check` writes nothing and fails (`OPENAPI_OUTDATED`, or `OPENAPI_MISSING`) when the committed `openapi.json` differs from what the app serves, listing the operations added, removed and changed: run it in CI. A job's `onFailure` now also runs when the queue fails the job for good without running it: with `@temenosjs/bullmq`, a job whose worker died twice while running it (BullMQ's stall limit) used to end failed without `onFailure`, whatever tries were left. Queue providers report that case with the new optional `JobRun.gaveUp` (ADR-143). `@temenosjs/bullmq` now needs `temenos` 1.10 or later. The upgrade guide has a "From 1.8 to 1.9" section for the 1.9.0 change where a POST that sets `set.status = 200` answers `200` instead of `201`.
