/** What `defineSeed()` returns: a named function `tmn db seed` can find and run. */
export interface Seed {
  readonly name: string
  run(): Promise<void>
}

/**
 * One seed: data an app needs before it is useful (roles, categories, a first librarian).
 * `tmn db seed` runs every seed a project exports, in the order it finds them.
 *
 * Write it so running it twice is harmless — check before inserting, or use
 * `onConflictDoNothing()`. Seeds use the `db` you already import, so they join an open
 * `transaction()` like any other code.
 *
 * @example
 * import { defineSeed } from '@temenosjs/drizzle'
 *
 * export const seedGenres = defineSeed('genres', async () => {
 *   await db.insert(genres).values([{ name: 'Fiction' }, { name: 'History' }]).onConflictDoNothing()
 * })
 */
export function defineSeed(name: string, run: () => Promise<void> | void): Seed {
  if (!name.trim()) throw new Error('defineSeed() needs a name, so `tmn db seed` can report it.')
  return {
    name,
    run: async () => {
      await run()
    },
  }
}
