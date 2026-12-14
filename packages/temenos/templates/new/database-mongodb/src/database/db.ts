import { mongoDatabase } from '@temenosjs/mongodb'
import { MongoClient } from 'mongodb'
import { env } from '../config/env'

// Transactions need a replica set (Atlas has one). `mongoDatabase()` makes every collection call inside
// `transaction()` join it automatically, also for collections you make once at the top of a file.
const client = new MongoClient(env.MONGODB_URL)
export const db = mongoDatabase(client.db())

// const books = db.collection<Book>('books')
