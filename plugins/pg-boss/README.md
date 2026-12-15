# @temenosjs/pg-boss

A durable job queue on your Postgres, for Temenos `job()` and `queue`. No Redis.

```bash
bun add @temenosjs/pg-boss
```

```ts
import { pgBoss } from '@temenosjs/pg-boss'

export const app = createApp().use(pgBoss({ url: env.DATABASE_URL })).use(loanModule)
```

- Options: `url` (required), `schema` (default `pgboss`), `max` connections (default 4), `pollSeconds` (default 2).
- pg-boss creates its tables in its own schema on start and migrates them itself.
- Retries use the job's policy (`job(name, handler, { retry })`); delivery is at least once.
- Add it before the modules that define jobs.

See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
