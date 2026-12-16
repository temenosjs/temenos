# @temenosjs/sqs

Runs Temenos `job()`s on [Amazon SQS](https://aws.amazon.com/sqs/). It implements the `Queue` contract.

## Install

```bash
tmn add sqs
```

```ts
import { sqs } from '@temenosjs/sqs'

export const app = createApp().use(sqs({ region: 'ap-south-1' })).use(loanModule)
```

The region and credentials come from the usual AWS places. One queue per job, created when first used
(`create: false` to require your own). Delays longer than 15 minutes are sent again until due; retries follow the
job's backoff. `queue.cancel` throws (SQS cannot find a message by key) and `cron()` runs on a timer behind the
database lock. See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
