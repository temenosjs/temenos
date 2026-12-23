# @temenosjs/mongodb

Connects a [MongoDB](https://www.mongodb.com) database to a Temenos app. It implements the `Database`
contract, so `transaction()` knows which database to use.

## Install

```bash
tmn add mongodb
```

or by hand: `bun add @temenosjs/mongodb mongodb`.

## What it adds

| | |
|---|---|
| Contract | `Database` (client, transactions, `ping`, duplicate-key errors, cron lock, outbox, files, audit log) |
| Errors | duplicate key → `409 DUPLICATE`, failed validator → `400` |
| Not included | `resource()`, `paginate()`, migrations, foreign keys, savepoints |
| Needs | a replica set (Atlas has one) for transactions |

```ts
import { mongoDatabase, mongodb } from '@temenosjs/mongodb'

export const db = mongoDatabase(new MongoClient(env.MONGODB_URL).db())
export const app = createApp().use(mongodb(db, { outbox: 'outbox_events' })).use(loanRoutes)
```

See the [database guide](https://temenosjs.github.io/temenos/guides/database).
To let people sign in, see [Better Auth with MongoDB](https://temenosjs.github.io/temenos/guides/better-auth-databases#mongodb).
