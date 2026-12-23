import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { env } from '../config/env'

// On AWS the credentials come from the role your app runs with. DynamoDB Local takes any.
const local = env.DYNAMODB_ENDPOINT && {
  endpoint: env.DYNAMODB_ENDPOINT,
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
}

// dynamodb(db) in app.ts makes the writes you `db.send()` inside `transaction()` one: all or none.
export const db = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: env.AWS_REGION,
    // a request waits at most 5 s for an answer, then the client gets 503 DATABASE_TIMEOUT
    requestHandler: { requestTimeout: 5_000, throwOnRequestTimeout: true },
    ...local,
  }),
  { marshallOptions: { removeUndefinedValues: true } },
)
