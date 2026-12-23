// What `tmn add dynamodb` writes to src/database/db.ts, on DynamoDB Local.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { settings } from '../fixtures/library'

export const db = DynamoDBDocumentClient.from(new DynamoDBClient(settings))
