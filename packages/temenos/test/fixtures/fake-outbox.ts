// An in-memory outbox and database for tests of what goes through the outbox.
import { Database, definePlugin } from '../../src'
import type { OutboxEntry, OutboxStore } from '../../src/plugins/contracts'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export interface OutboxRow extends Mutable<OutboxEntry> {
  state: 'ready' | 'delivered' | 'failed'
  retryAt: Date
  leasedUntil: number
  error: string | null
}

/** An outbox that behaves like the real one: rows are visible only once written. */
export function fakeOutbox() {
  const rows = new Map<string, OutboxRow>()
  const store: OutboxStore = {
    async write(_tx, entry) {
      rows.set(entry.id, {
        ...entry,
        attempts: 0,
        done: [],
        state: 'ready',
        retryAt: new Date(0),
        leasedUntil: 0,
        error: null,
      })
    },
    async claim({ names, limit, leaseMs, ids }) {
      const now = Date.now()
      const out: OutboxEntry[] = []
      for (const row of rows.values()) {
        if (out.length >= limit) break
        if (row.state !== 'ready' || !names.includes(row.name)) continue
        if (ids && !ids.includes(row.id)) continue
        if (row.retryAt.getTime() > now || row.leasedUntil > now) continue
        row.attempts += 1
        row.leasedUntil = now + leaseMs
        out.push({ ...row })
      }
      return out
    },
    async complete(id) {
      const row = rows.get(id)
      if (row) row.state = 'delivered'
    },
    async retry(id, { done, error, retryAt }) {
      const row = rows.get(id)
      if (!row) return
      row.done = done
      row.error = error
      row.retryAt = retryAt
      row.leasedUntil = 0
    },
    async fail(id, { done, error }) {
      const row = rows.get(id)
      if (!row) return
      row.state = 'failed'
      row.done = done
      row.error = error
    },
  }
  return { rows, store }
}

/** A database whose transactions are a log, with the given outbox (or none). */
export function fakeDatabase(store?: OutboxStore) {
  const log: string[] = []
  let next = 0
  const plugin = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        ...(store ? { outbox: store } : {}),
        async transaction(fn, outer) {
          const tx = { id: ++next }
          log.push(outer ? `savepoint ${tx.id}` : `begin ${tx.id}`)
          try {
            const result = await fn(tx)
            log.push(`commit ${tx.id}`)
            return result
          } catch (error) {
            log.push(`rollback ${tx.id}`)
            throw error
          }
        },
        ping: async () => {},
      }),
  })
  return { log, plugin: plugin() }
}
