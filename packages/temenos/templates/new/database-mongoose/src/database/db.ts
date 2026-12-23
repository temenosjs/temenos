import { createConnection } from 'mongoose'
import { env } from '../config/env'

// Transactions need a replica set (Atlas has one). mongoose(db) in app.ts makes every model of this
// connection join `transaction()` automatically, and waits for the connection when the app starts.
export const db = createConnection(env.MONGODB_URL)

// Make your models on it, for example in src/modules/books/books.model.ts:
// export const Book = db.model('Book', new Schema({ title: { type: String, required: true } }))
