import { clientGone, getContext, isCancelled, markWrite, type PendingEvent } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { RequestTimeoutException } from '../errors/exceptions'
import { afterCommit, persistEvents } from '../events/engine'
import { Database } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'
import { traced } from '../tracing'
import { activeTransaction, rawClient, turnOf, withTransaction } from './database'
import { transactionRequested } from './metrics'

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
      'transaction() needs a database, but no Database provider is installed. Add one in app.ts: app.use(drizzle(db)) with drizzle from @temenosjs/drizzle (before the modules that use it).',
    )
  }
  // the client was told 408: work that is still running must not change data behind its back
  if (isCancelled()) throw cancelled()
  const client = rawClient(provider.client)
  // a read replica may lag: after this the request reads the primary
  markWrite()
  const outer = activeTransaction(client)

  // Events emitted inside belong to the outermost transaction() of the request: they are written
  // with its data, delivered after it commits, and dropped if it (or the savepoint they were
  // emitted in) rolls back. `scope` is that transaction's list, or null when this is the outermost.
  const scope = getContext()?.outbox ?? null
  const entries: PendingEvent[] = scope ?? []
  const mark = entries.length
  // work registered with onCommit() (a file's pending row becoming confirmed) follows the same rule
  const hookScope = getContext()?.commit ?? null
  const hooks: Array<() => unknown> = hookScope ?? []
  const hookMark = hooks.length

  const outermost = outer === null || typeof outer !== 'object'
  const open = async () => {
    // /metrics: how long the outermost one waited for its connection, and how many are open (ADR-132)
    const started = outermost ? transactionRequested(registry) : undefined
    let ended: (() => void) | undefined
    const asked = performance.now()
    try {
      return (await provider.transaction(async (tx) => {
        ended = started?.()
        // The connection may have come after a wait. Answered 408 meanwhile, or the client has
        // hung up while this request stood in the queue for a connection: nobody waits for it, so
        // it does not start and the connection goes to a request that is still wanted. A request
        // that got its connection at once runs whatever the client does: the handler may already
        // have done work outside the database that this transaction records.
        if (isCancelled()) throw cancelled()
        if (outermost && performance.now() - asked > QUEUED_MS && clientGone()) throw gone()
        const result = await withTransaction(
          client,
          tx,
          fn,
          scope === null ? { outbox: entries, commit: hooks } : undefined,
        )
        // answered 408 while it ran: throwing here rolls the transaction back (events included)
        if (isCancelled()) throw cancelled()
        // still inside the database transaction: the events commit or roll back with the data
        if (scope === null && entries.length > 0) await persistEvents(registry, tx, entries)
        return result
      }, outer)) as Awaited<T>
    } finally {
      ended?.()
    }
  }

  const run = async (): Promise<Awaited<T>> => {
    try {
      const result = await (outermost ? open() : queued(turnOf(outer), open))
      if (scope === null) {
        if (entries.length > 0) await afterCommit(registry, entries)
        for (const hook of hooks.splice(0)) {
          try {
            await hook()
          } catch (error) {
            registry.logger.error('an after-commit step failed', { err: error })
          }
        }
      }
      return result
    } catch (error) {
      entries.length = scope === null ? 0 : mark
      hooks.length = scope === null ? 0 : hookMark
      throw error
    }
  }
  return traced(
    'db.transaction',
    { kind: 'internal', attributes: { 'db.nested': outer !== null } },
    run,
    registry,
  )
}

function cancelled(): RequestTimeoutException {
  return new RequestTimeoutException(
    'The request already timed out, so its database changes were rolled back',
  )
}

/** Waiting longer than this for a connection means the pool was busy: the request stood in a queue. */
const QUEUED_MS = 250

function gone(): RequestTimeoutException {
  return new RequestTimeoutException(
    'The client closed the connection before the transaction started, so it was not run',
  )
}

/**
 * Savepoints of one transaction share its connection; run at the same time, a rollback of one
 * silently undoes the others (verified on Postgres). So nested transactions take turns.
 */
export function queued<T>(turn: object, start: () => Promise<T>): Promise<T> {
  const previous = turns.get(turn) ?? Promise.resolve()
  const mine = previous.then(start)
  turns.set(
    turn,
    mine.then(
      () => undefined,
      () => undefined,
    ),
  )
  return mine
}

/** An open transaction (see `turnOf`) → the last nested transaction started in it (they run one by one). */
const turns = new WeakMap<object, Promise<unknown>>()
