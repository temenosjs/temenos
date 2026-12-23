// What `tmn add mongoose` writes to src/database/db.ts, on a database of its own.
import { createConnection } from 'mongoose'

export const db = createConnection(
  process.env.TEST_MONGODB_URL ?? 'mongodb://localhost:27019/?directConnection=true',
  { dbName: 'temenos_mongoose_readme', serverSelectionTimeoutMS: 1500 },
)
