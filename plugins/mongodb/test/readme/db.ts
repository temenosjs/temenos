// What `tmn add mongodb` writes to src/database/db.ts, on a database of its own.
import { MongoClient } from 'mongodb'
import { mongoDatabase } from '../../src'

export const client = new MongoClient(
  process.env.TEST_MONGODB_URL ?? 'mongodb://localhost:27019/?directConnection=true',
  { serverSelectionTimeoutMS: 1500 },
)
export const db = mongoDatabase(client.db('temenos_mongo_readme'))
