// Test helper, not shown in the docs: src/database/db.ts of an app, on a throwaway database.
import { mongoDatabase } from '@temenosjs/mongodb'
import { MongoClient } from 'mongodb'

export const client = new MongoClient(
  process.env.TEST_MONGODB_URL ?? 'mongodb://localhost:27019/?directConnection=true',
  { serverSelectionTimeoutMS: 1500 },
)
const raw = client.db('temenos_docs_better_auth_mongodb')
export const reachable = await raw.dropDatabase().catch(() => false)
export const db = mongoDatabase(raw)
