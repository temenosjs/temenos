---
'@temenosjs/sqs': minor
'@temenosjs/rabbitmq': minor
'temenos': minor
---

New `@temenosjs/sqs` and `@temenosjs/rabbitmq`: durable jobs on Amazon SQS and on RabbitMQ, with delays, retries and automatic reconnection. A queue provider may now leave `schedule` out: `cron()` then runs on a timer behind the database lock, as with no queue. Their `queue.cancel` throws, because neither broker can find a message by key. `tmn add sqs` and `tmn add rabbitmq` set them up. The queue contract test takes `features: { cancel: false }` for such a provider.
