// Data the app needs before it is useful: `tmn db seed` runs every seed exported from this file,
// in order. Write each one so running it twice is harmless.
//
//   import { defineSeed } from '@temenos/drizzle'
//   import { db } from './db'
//   import { genres } from '../modules/books/books.schema'
//
//   export const seedGenres = defineSeed('genres', async () => {
//     await db.insert(genres).values([{ name: 'Fiction' }]).onConflictDoNothing()
//   })
export {}
