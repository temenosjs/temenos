// A small library on DynamoDB, written the way a user would: db.ts and commands.
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb'
import { temenosTable } from '../../src'

export const settings = {
  endpoint: process.env.TEST_DYNAMODB_URL ?? 'http://localhost:18000',
  region: 'eu-west-1',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
}
export const db = DynamoDBDocumentClient.from(new DynamoDBClient(settings))
/** Another client, which sees what is really stored. */
export const outside = DynamoDBDocumentClient.from(new DynamoDBClient(settings))

export const reachable = await fetch(settings.endpoint).then(
  () => true,
  () => false,
)

const simple = (TableName: string) => ({
  TableName,
  BillingMode: 'PAY_PER_REQUEST' as const,
  AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' as const }],
  KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' as const }],
})
const TABLES = [temenosTable('dy_temenos'), simple('dy_members'), simple('dy_loans')]

export async function createTables() {
  for (const table of TABLES) {
    await outside.send(new DeleteTableCommand({ TableName: table.TableName })).catch(() => {})
    await outside.send(new CreateTableCommand(table))
  }
}
export async function dropTables() {
  for (const { TableName } of TABLES) await outside.send(new DeleteTableCommand({ TableName }))
}
/** Every item of a table, as another client sees them. */
export const stored = async (TableName: string) =>
  ((await outside.send(new ScanCommand({ TableName, ConsistentRead: true }))).Items ?? []).sort(
    (a, b) => String(a.id).localeCompare(String(b.id)),
  )
