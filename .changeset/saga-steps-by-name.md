---
"temenos": minor
---

Sagas now track their steps by name, so deploying a saga with steps added or removed no longer breaks the runs already in flight. A run waiting on a step whose position moved still takes its reply; an undo only undoes the steps that ran in that run (a run that never charged is never refunded); a run waiting on a step that was taken out is undone with the reason; and each instance warns at start about in-flight runs whose steps are gone. A step's request id now ends in the step's name (`<request>.saga:<id>:reserve-copy`), as the docs said; replies to runs started on 1.6 are still taken. `SagaRecord` gains the optional `stepName` and `ran`. `tmn gen resource` no longer says the routes need a login in an app without auth, and `tmn gen service` now says `bunx tmn dev --all`, like `tmn new system`.
