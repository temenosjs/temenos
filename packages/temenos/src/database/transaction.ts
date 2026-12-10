import { getContext } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { Database } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'
import { activeTransaction, rawClient, withTransaction } from './database'

/**
 * Runs `fn` in a database transaction. Every query through your `database()`-wrapped `db` inside
 * it, in any service, uses the transaction. It commits when `fn` finishes and rolls back when `fn`
 * throws (the error is rethrown).
 *
 * Inside another `transaction()` it opens a savepoint: if the inner one throws, only its writes
 * are undone, and the outer transaction can catch the error and carry on.
 *
 * Uses the database of the app's database plugin (`app.use(drizzle(db))`).
 *
 * @example
 * export const loanService = {
 *   async borrow(memberId: number, bookId: number) {
 *     return transaction(async () => {
 *       await db.update(books).set({ available: false }).where(eq(books.id, bookId))
 *       const [loan] = await db.insert(loans).values({ memberId, bookId }).returning()
 *       return loan
 *     })
 *   },
 * }
 */
export async function transaction<T>(fn: () => T | Promise<T>): Promise<Awaited<T>> {
  if (!getContext()) {
    throw new TemenosConfigError(
      'transaction() was called outside a request or job run, so it cannot tell which app (and database) to use. Call it from a route handler, a service called by one, or a job.',
    )
  }
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      'transaction() was called in a context that belongs to no app, so it cannot tell which database to use. Call it from a route handler, a service called by one, or a job of an app made with createApp().',
    )
  }
  const provider = getProvider(registry, Database)
  if (!provider) {
    throw new TemenosConfigError(
      'transaction() needs a database, but no Database provider is installed. Add one in app.ts: app.use(drizzle(db)) with drizzle from @temenos/drizzle (before the modules that use it).',
    )
  }
  const client = rawClient(provider.client)
  const outer = activeTransaction(client)
  const open = () =>
    provider.transaction((tx) => withTransaction(client, tx, async () => fn()), outer) as Promise<
      Awaited<T>
    >
  if (outer === null || typeof outer !== 'object') return open()

  // Savepoints of one transaction share its connection; run at the same time, a rollback of one
  // silently undoes the others (verified on Postgres). So nested transactions take turns.
  const previous = turns.get(outer) ?? Promise.resolve()
  const mine = previous.then(open)
  turns.set(
    outer,
    mine.then(
      () => undefined,
      () => undefined,
    ),
  )
  return mine
}

/** Open transaction handle → the last nested transaction started in it (they run one by one). */
const turns = new WeakMap<object, Promise<unknown>>()
