// ADR-191: slow and repeated requests.
import { afterAll, expect, it } from 'bun:test'
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  ExecuteStatementCommand,
} from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { transaction } from 'temenos'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { dynamodb } from '../src'
import { outside, reachable, settings } from './fixtures/library'

const db = DynamoDBDocumentClient.from(new DynamoDBClient(settings))
const TableName = 'dy_queries'
afterAll(async () => {
  if (reachable) await outside.send(new DeleteTableCommand({ TableName }))
})

it.skipIf(!reachable)('counts each request once, and shows it without values', async () => {
  await outside.send(new DeleteTableCommand({ TableName })).catch(() => {})
  await outside.send(
    new CreateTableCommand({
      TableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    }),
  )
  const seen = await watchQueries(dynamodb(db), async () => {
    await times(6, (id) => db.send(new GetCommand({ TableName, Key: { id: `member-${id}` } })))
    await times(5, (id) =>
      db.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: 'id = :id',
          ExpressionAttributeValues: { ':id': `ann-${id}@example.com` },
        }),
      ),
    )
    // two writes, one request
    await transaction(async () => {
      await db.send(new PutCommand({ TableName, Item: { id: 'a' } }))
      await db.send(new PutCommand({ TableName, Item: { id: 'b' } }))
    })
    await new Promise((done) =>
      db.send(new GetCommand({ TableName, Key: { id: 'a' } }), () => done(undefined)),
    )
    await db.send(
      new ExecuteStatementCommand({
        Statement: `select * from "${TableName}" where id = 'ann@example.com'`,
      }),
    )
  })
  // with the check at startup, which the first request does here
  expect(seen.count).toBe(15)
  expect(seen.repeated).toMatchObject([{ times: 7, query: 'Get dy_queries { id }' }])
  expect(JSON.stringify(seen)).not.toContain('example.com')
})
