// Data the app needs before it is useful: `tmn db seed` runs every seed exported from this file,
// in order. Write each one so running it twice is harmless.
//
// @if database=postgres
//   import { defineSeed } from '@temenosjs/drizzle'
// @end
// @if database=mysql
//   import { defineSeed } from '@temenosjs/drizzle/mysql'
// @end
// @if database=sqlite
//   import { defineSeed } from '@temenosjs/drizzle/sqlite'
// @end
//   import { db } from './db'
//   import { genres } from '../modules/books/books.schema'
//
//   export const seedGenres = defineSeed('genres', async () => {
// @if database=mysql
//     await db.insert(genres).ignore().values([{ name: 'Fiction' }])
// @else
//     await db.insert(genres).values([{ name: 'Fiction' }]).onConflictDoNothing()
// @end
//   })
export {}
