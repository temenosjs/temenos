import { queryStarted } from 'temenos'

/** Clients whose `query` tells the app when it starts and ends. */
const watched = new WeakSet<object>()

type Query = (...args: unknown[]) => unknown

/**
 * Reports every query of a node-postgres `Pool` to the app (ADR-191), for the slow query log, the
 * N+1 check and `/metrics`. The time is the query's own, without the wait for a connection. The
 * pool announces each client before handing it out, so connections opened earlier are covered too.
 * Does nothing for another kind of pool.
 *
 * This file is the same in every plugin on node-postgres; a test compares them.
 */
export function watchPool(pool: unknown): void {
  const source = pool as { on?: (event: string, fn: (client: object) => void) => void } | undefined
  if (typeof source?.on !== 'function' || watched.has(source)) return
  watched.add(source)
  source.on('acquire', watchClient)
}

/** The same for one client, for a library with a pool of its own. */
export function watchClient(client: object): void {
  if (watched.has(client)) return
  watched.add(client)
  const target = client as { query: Query }
  const query = target.query
  target.query = function (this: unknown, ...args: unknown[]) {
    const first = args[0] as string | { text?: unknown } | undefined
    const text = typeof first === 'string' ? first : first?.text
    // a cursor or stream (`submit`) has no single end
    if (typeof text !== 'string' || typeof (first as { submit?: unknown }).submit === 'function')
      return query.apply(this, args)
    const ended = queryStarted(text)
    const last = args.at(-1)
    if (typeof last === 'function') {
      args[args.length - 1] = (...result: unknown[]) => {
        ended()
        return (last as Query)(...result)
      }
      return query.apply(this, args)
    }
    const result = query.apply(this, args) as Promise<unknown>
    if (typeof result?.then === 'function') result.then(ended, ended)
    return result
  }
}
