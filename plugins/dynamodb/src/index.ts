import { ListTablesCommand } from '@aws-sdk/client-dynamodb'
import { type DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb'
import { cron, Database, definePlugin, provider, storage } from 'temenos'
import { commit, joinTransactions, Writes } from './buffer'
import { dynamodbClassifier, dynamodbTimeout } from './classify'
import { auditStore, filesStore, lock, outboxStore } from './stores'

export { conditionFailed } from './classify'
export { temenosTable } from './table'

/** Options of `dynamodb()`. */
export interface DynamoDbOptions {
  /**
   * The table for what Temenos JS keeps itself: events that survive a crash, which files are in use, the
   * audit log and the lock that makes a cron run on one instance. Its shape is `temenosTable(name)`.
   * Without it, events are delivered from memory only and crons run on every instance.
   */
  table?: string
}

const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000

/** Read by `testApp({ database: 'rollback' })`: why this database cannot do it. */
const NO_ROLLBACK_TESTS = Symbol.for('temenos.noRollbackTests')

/**
 * Connects your DynamoDB document client to the app, so `transaction()` knows which database to use.
 * The writes you `db.send()` inside it are collected and sent at its end as one `TransactWriteItems`:
 * all of them happen, or none. Reads are answered at once and do not see them yet. Add it in `app.ts`
 * before the modules that use it.
 *
 * @example
 * // src/database/db.ts
 * export const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: env.AWS_REGION }))
 *
 * // src/app.ts
 * import { dynamodb } from '@temenosjs/dynamodb'
 * export const app = createApp().use(dynamodb(db, { table: 'temenos' })).use(loanRoutes)
 */
export function dynamodb(db: DynamoDBDocumentClient, options: DynamoDbOptions = {}) {
  const { table } = options
  const send = joinTransactions(db)

  const ping = async () => {
    if (table) {
      await send(new GetCommand({ TableName: table, Key: { pk: 'ping', sk: 'ping' } }))
      return
    }
    await send(new ListTablesCommand({ Limit: 1 })).catch((error: unknown) => {
      // it answered, and this app may not list tables: that is how it should be
      if ((error as { name?: string }).name !== 'AccessDeniedException') throw error
    })
  }

  return definePlugin({
    name: 'dynamodb',
    temenos: '^1',
    provides: Database,
    jobs: table ? [filesCleanup] : [],
    async onStart() {
      await ping().catch((error: unknown) => {
        if (table && (error as { name?: string }).name === 'ResourceNotFoundException')
          throw new Error(
            `The DynamoDB table '${table}' (the \`table\` option of dynamodb()) does not exist in this region and account. Create it: temenosTable('${table}') describes it.`,
            { cause: error },
          )
        throw error
      })
    },
    setup: ({ provide }) => {
      const database = {
        client: db,
        async transaction<T>(fn: (tx: unknown) => Promise<T>, outer?: unknown): Promise<T> {
          if (outer instanceof Writes) {
            const mark = outer.items.length
            try {
              return await fn(outer)
            } catch (error) {
              outer.items.length = mark
              throw error
            }
          }
          const writes = new Writes()
          const result = await fn(writes)
          await commit(send, writes)
          return result
        },
        ping,
        ...(table && {
          tryLock: lock(send, table),
          outbox: outboxStore(send, table),
          files: filesStore(send, table),
          audit: auditStore(send, table),
        }),
        classify: dynamodbClassifier,
        // no answer in time, or too many requests → 503 DATABASE_TIMEOUT
        timeout: dynamodbTimeout,
        [NO_ROLLBACK_TESTS]:
          "DynamoDB has no transaction that stays open, so testApp({ database: 'rollback' }) cannot undo a test on it. Use testApp(app) and DynamoDB Local, and give every test ids of its own.",
      }
      provide(Database, database)
    },
    health: ping,
  })()
}

const filesCleanup = cron('files-cleanup', '17 * * * *', async () => {
  const files = provider(Database).files
  if (!files) return
  for (;;) {
    const keys = await files.pending({
      olderThan: new Date(Date.now() - ORPHAN_AFTER_MS),
      limit: 200,
    })
    for (const key of keys) await storage.delete(key)
    if (keys.length < 200) return
  }
})
