---
"temenos": patch
---

A status the handler chose always wins over the response defaults: a POST that sets `set.status = 200` (or returns `status(200, value)`) now answers `200` instead of `201`, and a DELETE that sets `200` is no longer turned into `204`. Idempotency replays such a POST as `200`. A POST or DELETE that chooses nothing still answers `201` / `204`.
