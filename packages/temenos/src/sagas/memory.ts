import type { SagaRecord, SagaStore } from '../plugins/contracts'

const FINISHED = new Set(['done', 'compensated', 'failed'])

/** A saga's state is copied in and out, so callers never share (and mutate) a stored object. */
const copy = (record: SagaRecord): SagaRecord => structuredClone(record)

/**
 * Saga state kept in this process's memory: what an app without a saga table uses, and what
 * tests share between two apps to act out a crash. Lost on restart.
 *
 * @example
 * import { memorySagaStore } from 'temenos/testing'
 *
 * const store = memorySagaStore()
 */
export function memorySagaStore(): SagaStore {
  const rows = new Map<string, SagaRecord>()
  return {
    async insert(_tx, record) {
      if (rows.has(record.id)) return false
      rows.set(record.id, copy(record))
      return true
    },
    async get(id) {
      const row = rows.get(id)
      return row ? copy(row) : undefined
    },
    async update(_tx, record, expected) {
      const row = rows.get(record.id)
      if (!row || row.version !== expected) return false
      rows.set(record.id, copy(record))
      return true
    },
    async due({ now, limit }) {
      return [...rows.values()]
        .filter(
          (r) =>
            !FINISHED.has(r.status) && r.wakeAt !== null && r.wakeAt.getTime() <= now.getTime(),
        )
        .sort((a, b) => (a.wakeAt?.getTime() ?? 0) - (b.wakeAt?.getTime() ?? 0))
        .slice(0, limit)
        .map(copy)
    },
    async list({ name, status, limit }) {
      return [...rows.values()]
        .filter(
          (r) => (name === undefined || r.name === name) && (!status || status.includes(r.status)),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(copy)
    },
  }
}
