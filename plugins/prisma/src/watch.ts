import { queryStarted } from 'temenos'

const watched = new WeakSet<object>()

type Loose = Record<string, unknown>
type Method = (...args: unknown[]) => Promise<unknown>

/**
 * Reports every query Prisma sends to the app (ADR-191), for the slow query log, the N+1 check and
 * `/metrics`. Prisma's own query events are only sent when the client was made with `log`, so this
 * wraps the driver adapter the client was given: `connect()` makes the connection all queries go
 * through, and `startTransaction()` one per transaction. A client without an adapter is left alone.
 */
export function watchAdapter(client: unknown): void {
  const factory = (client as { _engineConfig?: { adapter?: Loose } })._engineConfig?.adapter
  if (!factory || typeof factory.connect !== 'function' || watched.has(factory)) return
  watched.add(factory)
  after(factory, 'connect', (connection) => {
    watchQueries(connection)
    after(connection, 'startTransaction', watchQueries)
  })
}

/** Hands what `target[name]()` resolves to to `then`, before the caller gets it. */
function after(target: Loose, name: string, then: (result: Loose) => void): void {
  const original = target[name]
  if (typeof original !== 'function') return
  target[name] = async (...args: unknown[]) => {
    const result = await (original as Method).apply(target, args)
    then(result as Loose)
    return result
  }
}

function watchQueries(connection: Loose): void {
  for (const name of ['queryRaw', 'executeRaw']) {
    const original = connection[name]
    if (typeof original !== 'function') continue
    connection[name] = async (...args: unknown[]) => {
      const statement = (args[0] as { sql?: unknown } | undefined)?.sql
      const ended = typeof statement === 'string' ? queryStarted(statement) : undefined
      try {
        return await (original as Method).apply(connection, args)
      } finally {
        ended?.()
      }
    }
  }
}
