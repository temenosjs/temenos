import { CreateTableCommand, type CreateTableCommandInput } from '@aws-sdk/client-dynamodb'
import { temenosTable } from '@temenosjs/dynamodb'
import { db } from './db'

// The tables of your app. On your computer and in tests, `bun src/database/tables.ts` makes the ones that
// are not there yet. In production, describe the same ones where your other AWS resources are.
export const tables: CreateTableCommandInput[] = [
  temenosTable('temenos'), // events, files, the audit log and cron locks
  // {
  //   TableName: 'books',
  //   BillingMode: 'PAY_PER_REQUEST',
  //   AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
  //   KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
  // },
]

export async function createTables(): Promise<void> {
  for (const table of tables)
    await db.send(new CreateTableCommand(table)).catch((error: Error) => {
      if (error.name !== 'ResourceInUseException') throw error // it is there already
    })
}

if (import.meta.main) await createTables()
