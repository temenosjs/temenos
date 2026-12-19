---
"temenos": minor
"@temenosjs/bullmq": minor
"@temenosjs/pg-boss": minor
"@temenosjs/sqs": minor
"@temenosjs/rabbitmq": minor
---

`job(name, handler, { onFailure })` runs once when a job's last try fails, with the payload and the error, in the job's tenant (ADR-137). Queue plugins now tell the handler which try it runs (`{ attempt }`); `t.queue.run(job, { attempt })` runs recorded jobs as that try. `tmn openapi --out` (and every `tmn` command that loads the app) no longer cuts off a large answer such as a 1 MB OpenAPI document.
