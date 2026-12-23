import type { Sequelize, Transaction } from 'sequelize'
import { database } from 'temenos'

/** Read off a `database()` wrapper: the open transaction of the request (see temenos' database.ts). */
const ACTIVE = Symbol.for('temenos.activeTransaction')

interface Joined {
  /** A transaction on a connection of its own, also when another one is open. */
  begin(): Promise<Transaction>
}
const joined = new WeakMap<Sequelize, Joined>()

type Options = { transaction?: Transaction | null } | undefined

/**
 * Makes everything that goes through the instance join the open `transaction()`: models and
 * associations send every statement through its `query()`, and `findOrCreate()` and your own
 * `db.transaction()` go through its `transaction()`. Both are changed in place, because models keep a
 * reference to the instance. A query with a `transaction` of its own, or `null`, is left alone.
 */
export function joinTransactions(db: Sequelize): Joined {
  const known = joined.get(db)
  if (known) return known
  const wrapper = database(db) as unknown as Record<symbol, unknown>
  const active = () => wrapper[ACTIVE] as Transaction | undefined

  const query = db.query.bind(db) as (sql: unknown, options?: Options) => Promise<unknown>
  const transaction = db.transaction.bind(db) as (
    options?: Options,
    work?: (tx: Transaction) => Promise<unknown>,
  ) => Promise<unknown>
  Object.assign(db, {
    query(sql: unknown, options?: Options) {
      const open = options?.transaction === undefined ? active() : undefined
      return query(sql, open ? { ...options, transaction: open } : options)
    },
    transaction(first?: Options | ((tx: Transaction) => Promise<unknown>), second?: never) {
      const [options, work] = typeof first === 'function' ? [undefined, first] : [first, second]
      const open = options?.transaction === undefined ? active() : undefined
      return transaction(open ? { ...options, transaction: open } : options, work)
    },
  })
  const result: Joined = { begin: () => transaction() as Promise<Transaction> }
  joined.set(db, result)
  return result
}
