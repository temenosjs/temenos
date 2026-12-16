# @temenosjs/rabbitmq

Runs Temenos `job()`s on [RabbitMQ](https://www.rabbitmq.com). It implements the `Queue` contract.

## Install

```bash
tmn add rabbitmq
```

```ts
import { rabbitmq } from '@temenosjs/rabbitmq'

export const app = createApp().use(rabbitmq()).use(loanModule) // RABBITMQ_URL
```

Durable queues named `<prefix>.<job>`, retries with backoff, delayed jobs through a ladder of wait queues (accurate to
about a second), and automatic reconnection. `queue.cancel` throws (RabbitMQ cannot take a message back by key) and
`cron()` runs on a timer behind the database lock. See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
