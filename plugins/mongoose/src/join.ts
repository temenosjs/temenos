import { AsyncLocalStorage } from 'node:async_hooks'
import type { Connection, mongo } from 'mongoose'
import { database } from 'temenos'

/** Read off a `database()` wrapper: the open transaction of the request (see temenos' database.ts). */
const ACTIVE = Symbol.for('temenos.activeTransaction')
/** On a connection that was joined already. */
const JOINED = Symbol.for('temenos.mongoose.joined')

interface Store {
  session: mongo.ClientSession
}

/**
 * Makes every model of the connection join the open `transaction()`.
 *
 * Mongoose can do this for its own `connection.transaction()`: with the setting
 * `transactionAsyncLocalStorage`, each operation without a `session` asks a store on `connection.base`
 * for one. This gives the connection such a store, which answers the session of the open
 * `transaction()`. It is on the connection and not on Mongoose itself, because one Mongoose can have
 * several connections and a session belongs to one of them.
 *
 * Returns what tells that session, for the plugin's own operations.
 */
export function joinTransactions(connection: Connection): () => mongo.ClientSession | undefined {
  const db = connection as unknown as Record<PropertyKey, unknown>
  const wrapper = database(connection) as unknown as Record<symbol, unknown>
  const active = () => wrapper[ACTIVE] as mongo.ClientSession | undefined
  if (db[JOINED]) return active

  class Sessions extends AsyncLocalStorage<Store> {
    override getStore(): Store | undefined {
      // inside Mongoose's own connection.transaction(), its session is the closer one
      const own = super.getStore()
      if (own) return own
      const session = active()
      return session && { session }
    }
  }
  db.base = Object.create(db.base as object, {
    transactionAsyncLocalStorage: { value: new Sessions() },
  })
  Object.defineProperty(connection, JOINED, { value: true })
  return active
}
