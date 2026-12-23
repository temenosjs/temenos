import { database } from 'temenos'
import type { DataSource, EntityManager, QueryRunner } from 'typeorm'

/** Read off a `database()` wrapper: the open transaction of the request (see temenos' database.ts). */
const ACTIVE = Symbol.for('temenos.activeTransaction')
/** On a data source that was connected already. */
const JOINED = Symbol.for('temenos.typeorm.joined')

type Loose = Record<PropertyKey, unknown>

/**
 * Makes everything that goes through the data source join the open `transaction()`: `db.manager`,
 * repositories (also those made once at the top of a file), query builders, `db.query()` and entities
 * that extend `BaseEntity`. The data source is changed in place, because entities and repositories
 * keep a reference to it.
 *
 * All of these ask one place which connection to use: `queryRunner` of the data source's own manager.
 * It is empty in plain TypeORM ("take one from the pool"), and here it answers the open transaction's.
 *
 * Returns what tells that connection, for the plugin's own queries.
 */
export function joinTransactions(db: DataSource): () => QueryRunner | undefined {
  const source = db as unknown as Loose
  const wrapper = database(db) as unknown as Loose
  const active = () => wrapper[ACTIVE] as QueryRunner | undefined
  if (source[JOINED]) return active

  const manager = db.manager as EntityManager & Loose
  let making = false
  Object.defineProperty(manager, 'queryRunner', {
    configurable: true,
    get: () => (making ? undefined : active()),
  })
  // A repository keeps the runner it was made with, and the manager keeps the repository. One made
  // inside a transaction would hold on to it after the end, so all are made without one.
  for (const name of ['getRepository', 'getTreeRepository', 'withRepository'] as const) {
    const original = (manager[name] as (...args: unknown[]) => unknown).bind(manager)
    Object.defineProperty(manager, name, {
      configurable: true,
      value: (...args: unknown[]) => {
        making = true
        try {
          return original(...args)
        } finally {
          making = false
        }
      },
    })
  }

  // the two that take the runner as an argument instead of asking the manager
  const query = db.query.bind(db) as (...args: unknown[]) => Promise<unknown>
  source.query = (text: string, values?: unknown[], runner?: QueryRunner) =>
    query(text, values, runner ?? active())
  const builder = db.createQueryBuilder.bind(db) as (...args: unknown[]) => unknown
  source.createQueryBuilder = (entityOrRunner?: unknown, alias?: string, runner?: QueryRunner) =>
    alias ? builder(entityOrRunner, alias, runner ?? active()) : builder(entityOrRunner ?? active())

  Object.defineProperty(db, JOINED, { value: true })
  return active
}
