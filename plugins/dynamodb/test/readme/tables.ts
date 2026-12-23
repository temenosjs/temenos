import { CreateTableCommand, type CreateTableCommandInput } from '@aws-sdk/client-dynamodb'
import { temenosTable } from '../../src'
import { db } from './db'

// #region tables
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
// #endregion tables

export async function createTables(): Promise<void> {
  for (const table of tables)
    await db.send(new CreateTableCommand(table)).catch((error: Error) => {
      if (error.name !== 'ResourceInUseException') throw error
    })
}
