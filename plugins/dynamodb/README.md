# @temenosjs/dynamodb

Connects your app to [Amazon DynamoDB](https://aws.amazon.com/dynamodb/) with the AWS SDK. You send the SDK's commands as you know them. The plugin adds all-or-nothing writes that span your services, clear errors for the client, events that are never lost, an audit log and a lock for crons.

DynamoDB works differently from a SQL database, and some of Temenos JS cannot work on it. Read [What is different](#what-is-different) before you choose it. For most apps, Postgres with [`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) is less work.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx temenos add dynamodb
```

This adds the package and the AWS SDK, writes `src/database/db.ts` and `src/database/tables.ts`, connects the plugin in `src/app.ts` and declares `AWS_REGION` and `DYNAMODB_ENDPOINT` in `src/config/env.ts`.

## Set it up

1. Run DynamoDB on your computer, and name it in `.env`:

   ```bash
   docker run -d -p 8000:8000 amazon/dynamodb-local
   ```

   ```bash
   AWS_REGION=us-east-1
   DYNAMODB_ENDPOINT=http://localhost:8000
   ```

2. List your tables, and make them with `bun src/database/tables.ts`:

```ts
// src/database/tables.ts
const simple = (name: string): CreateTableCommandInput => ({
  TableName: name,
  BillingMode: 'PAY_PER_REQUEST',
  AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
  KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
})

export const tables = [
  temenosTable('temenos'), // events, files, the audit log and cron locks
  simple('books'),
  simple('loans'),
]
```

3. For production, leave `DYNAMODB_ENDPOINT` out, and describe the same tables where your other AWS resources are (Terraform, CDK, CloudFormation). The app's role needs `GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem` and `Query` on them, and `Query` on their indexes.

The table `temenos` belongs to the plugin. Its key is `pk` and `sk`. It has two indexes with all attributes: `gsi1` on `pk1` and `sk1`, and `gsi2` on `pk2` and `sk2`. All six are strings.

## Usage

```ts
// src/app.ts
export const app = createApp()
  .use(dynamodb(db, { table: 'temenos' })) // before the modules
  .use(loanRoutes)
```

A new book. The condition keeps an existing one from being overwritten:

```ts
export const bookService = {
  async add(book: { id: string; title: string }) {
    await db.send(
      new PutCommand({
        TableName: 'books',
        Item: { ...book, available: true },
        ConditionExpression: 'attribute_not_exists(id)', // there already: 409 DUPLICATE
      }),
    )
    return { id: book.id }
  },
}
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  async borrow(memberId: string, bookId: string) {
    const loan = { id: crypto.randomUUID(), memberId, bookId }
    try {
      await transaction(async () => {
        await db.send(
          new UpdateCommand({
            TableName: 'books',
            Key: { id: bookId },
            UpdateExpression: 'set available = :no',
            ConditionExpression: 'available = :yes',
            ExpressionAttributeValues: { ':yes': true, ':no': false },
          }),
        )
        await db.send(new PutCommand({ TableName: 'loans', Item: loan }))
        emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      }) // both writes are sent here
    } catch (error) {
      if (conditionFailed(error)) throw LoanError.NOT_AVAILABLE() // nothing was written
      throw error
    }
    return { id: loan.id }
  },
}
```

The writes inside `transaction()` are collected and sent at its end in one request: all of them happen, or none. `PutCommand`, `UpdateCommand`, `DeleteCommand`, `BatchWriteCommand` and `TransactWriteCommand` take part, also in other services it calls. If your code throws, nothing is sent. A `transaction()` inside another one is a step of its own: when it throws and you catch the error, only its writes are dropped.

To write only if another item exists, add a check:

```ts
// in transaction(): no such book, no writes, and the client gets 409 REFERENCE_ERROR
const book = { TableName: 'books', Key: { id: bookId } }
const exists = { ConditionCheck: { ...book, ConditionExpression: 'attribute_exists(id)' } }
await db.send(new TransactWriteCommand({ TransactItems: [exists] }))
```

### What is different

- **Reads inside `transaction()` do not see its writes.** They are not sent yet. Read first, then write, and put what you relied on in a condition, as `borrow` does.
- **A condition fails at the end of `transaction()`,** not at the `db.send()` that has it. So catch it around `transaction()`. In a nested one, that is the end of the outermost.
- **At most 100 writes, and one for each item.** Every event and audit entry counts as a write too.
- **No `ReturnValues` inside `transaction()`,** because there is nothing to return yet.
- **No `testApp(app, { database: 'rollback' })`.** See [Testing](#testing).
- **No `resource()`, migrations or `tmn db`.** Lists, filters and pages are queries you write.
- **Sagas, notifications and the inbox of a message broker** have no store here, so they are kept in memory.

## Options

`dynamodb(db, options)` takes the document client and:

| Option | Default | What it does |
|---|---|---|
| `table` | none | The table for events, files, the audit log and cron locks. Without it, events are kept in memory and a cron runs on every instance |

`temenosTable(name)` describes that table for `CreateTableCommand`. `conditionFailed(error)` tells whether a write did not happen because its condition was not met.

The plugin reads no environment variables. `AWS_REGION` and `DYNAMODB_ENDPOINT` belong to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A `PutCommand` with `attribute_not_exists` finds the item | `409 DUPLICATE` |
| A `ConditionCheck` with `attribute_exists` finds nothing | `409 REFERENCE_ERROR` |
| Another condition is not met | `500`, unless you catch it with `conditionFailed()` |
| DynamoDB does not answer in time, asks to slow down, or the items stay in use | `503 DATABASE_TIMEOUT` |
| DynamoDB cannot be reached | `500`, and `/ready` answers `503` |

Two transactions on the same item at the same moment are tried again by the plugin, up to five times.

| What you see | Why | Fix |
|---|---|---|
| `The DynamoDB table 'temenos' … does not exist` | The plugin's table is missing | `bun src/database/tables.ts`, or create it on AWS |
| `cannot include multiple operations on one item` | Two writes of one `transaction()` are for the same item | Make them one update |
| `PutItemCommand cannot take part in transaction()` | It is a command of the plain client | Use `PutCommand` from `@aws-sdk/lib-dynamodb` |
| `Could not load credentials from any providers` | No role and no local endpoint | Set `DYNAMODB_ENDPOINT`, or give the app a role |

An event or audit entry can take a moment to appear in a list, because DynamoDB updates indexes just after the write. All waiting events share one key of `gsi1`, which takes about 1,000 writes a second. An app that emits more needs another outbox.

## Testing

Run the tests on DynamoDB Local, with the tables made by `src/database/tables.ts`. Nothing is undone at the end, so give each test ids of its own:

```ts
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app)
  const send = (path: string, body: unknown) =>
    t.request(path, {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const id = crypto.randomUUID() // of this test only
  await send('/loans/books', { id, title: 'Dune' })

  expect((await send('/loans', { bookId: id })).status).toBe(201)
  expect((await send('/loans', { bookId: id })).status).toBe(409)
  await t.stop()
})
```

See the [database guide](https://temenosjs.github.io/temenos/guides/database#dynamodb).
