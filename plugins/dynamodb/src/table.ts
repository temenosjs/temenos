import type { CreateTableCommandInput } from '@aws-sdk/client-dynamodb'

/** The attributes of the plugin's own table: its key, and those of its two indexes. */
export interface Keys {
  pk: string
  sk: string
  pk1?: string
  sk1?: string
  pk2?: string
  sk2?: string
}
export const INDEX_1 = 'gsi1'
export const INDEX_2 = 'gsi2'

const key = (pk: string, sk: string): CreateTableCommandInput['KeySchema'] => [
  { AttributeName: pk, KeyType: 'HASH' },
  { AttributeName: sk, KeyType: 'RANGE' },
]

/**
 * The table `dynamodb(db, { table })` keeps events, files, the audit log and locks in, as
 * `CreateTableCommand` takes it. For a script that makes the tables on your computer and in tests; in
 * production, describe the same table where the others are (Terraform, CDK, CloudFormation).
 *
 * @example
 * await db.send(new CreateTableCommand(temenosTable('temenos')))
 */
export function temenosTable(name: string): CreateTableCommandInput {
  const all = { Projection: { ProjectionType: 'ALL' as const } }
  return {
    TableName: name,
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: ['pk', 'sk', 'pk1', 'sk1', 'pk2', 'sk2'].map((AttributeName) => ({
      AttributeName,
      AttributeType: 'S',
    })),
    KeySchema: key('pk', 'sk'),
    GlobalSecondaryIndexes: [
      { IndexName: INDEX_1, KeySchema: key('pk1', 'sk1'), ...all },
      { IndexName: INDEX_2, KeySchema: key('pk2', 'sk2'), ...all },
    ],
  }
}
