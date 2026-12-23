import { type EntityManager, type MikroORM, TransactionContext } from '@mikro-orm/postgresql'
import { database } from 'temenos'

/** Read off a `database()` wrapper: the open transaction, and the request or job (see temenos' database.ts). */
const ACTIVE = Symbol.for('temenos.activeTransaction')
const SCOPE = Symbol.for('temenos.requestScope')

// biome-ignore lint/suspicious/noExplicitAny: whatever driver, manager and entities the app chose
export type AnyOrm = MikroORM<any, any>

/** The entity managers of one ORM: which one `orm.em` stands for now, and the transactions on it. */
export interface Managers {
  /** The open transaction's entity manager, if there is one. */
  active(): EntityManager | undefined
  /** Runs `work` in a transaction, or in a savepoint of `outer`. What it left to write is written at the end. */
  transaction<T>(work: (em: EntityManager) => Promise<T>, outer?: EntityManager): Promise<T>
}

/**
 * An entity manager remembers the entities it has loaded and the changes to them, so every request
 * needs one of its own, and `orm.em` asks the `context` setting which. Here it answers the open
 * transaction's, else the request's or job's own, made when it is first asked for.
 */
function manage(orm: AnyOrm): Managers {
  const wrapper = database(orm as object) as unknown as Record<symbol, unknown>
  const active = () => wrapper[ACTIVE] as EntityManager | undefined
  const scope = () => wrapper[SCOPE] as object | undefined
  /** The request or job that opened a transaction. */
  const openedBy = new WeakMap<EntityManager, object>()
  const outermost = new WeakSet<EntityManager>()
  /** The manager of each request or job, and the transaction it was made in (a rollback test's). */
  const own = new WeakMap<object, { em: EntityManager; tx: EntityManager | undefined }>()

  /** In a rollback test every request runs in the test's transaction. It must not see its entities. */
  const foreign = (tx: EntityManager) => {
    const by = scope()
    return !by || openedBy.get(tx) !== by
  }
  const forkOf = (tx: EntityManager | undefined): EntityManager =>
    tx
      ? tx.fork({ keepTransactionContext: true })
      : (orm.em.fork({ disableContextResolution: true }) as EntityManager)

  const before = orm.config.get('context')
  const current = (name: string): EntityManager | undefined => {
    const tx = active()
    if (tx && !foreign(tx)) return tx
    const theirs = tx ? undefined : (before(name) as EntityManager | undefined)
    const by = scope()
    if (theirs || !by) return theirs
    const kept = own.get(by)
    if (kept && kept.tx === tx) return kept.em
    const em = forkOf(tx)
    own.set(by, { em, tx })
    return em
  }
  orm.config.set('context', current as never)

  return {
    active,
    async transaction(work, outer) {
      const by = scope()
      // A nested one is called from inside the outer. Only a rollback test opens one from elsewhere: its
      // transaction belongs to the test, although the first request made it.
      const inside = TransactionContext.getEntityManager(orm.em.name) !== undefined
      if (outer && !inside && outermost.has(outer)) openedBy.delete(outer)
      const run = async (em: EntityManager) => {
        if (by) openedBy.set(em, by)
        if (!outer) outermost.add(em)
        return work(em)
      }
      if (outer && foreign(outer))
        return forkOf(outer).transactional(async (em) => {
          const result = await run(em)
          // as at the end of a request: a change that was never flushed is not written
          em.clear()
          return result
        })
      const from = outer ?? current(orm.em.name) ?? forkOf(undefined)
      return from.transactional(run)
    },
  }
}

const managed = new WeakMap<AnyOrm, Managers>()

/** The managers of `orm`: the same ones for every app on it (tests make several). */
export function managersOf(orm: AnyOrm): Managers {
  let found = managed.get(orm)
  if (!found) {
    found = manage(orm)
    managed.set(orm, found)
  }
  return found
}
