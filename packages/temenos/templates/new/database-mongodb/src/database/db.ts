import { database } from '@temenosjs/mongodb'
import { MongoClient } from 'mongodb'
import { env } from '../config/env'

// Transactions need a replica set (Atlas has one). `database()` makes every collection call inside
// `transaction()` join it automatically, also for collections you make once at the top of a file.
const client = new MongoClient(env.MONGODB_URL)
export const db = database(client.db())

// const books = db.collection<Book>('books')
