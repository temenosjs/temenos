import type { RedisClient } from 'bun'

/** One command waiting for its answer, in the order they were sent. */
interface Waiting {
  readonly until: number
  readonly fail: (error: Error) => void
  previous: Waiting | undefined
  next: Waiting | undefined
}

/** Sends a command (`send` starts it) and answers what Redis does, or fails when that takes too long. */
export type Run = <T>(send: () => Promise<T>) => Promise<T>

/**
 * How the plugin talks to Redis (ADR-199).
 *
 * Commands of requests that arrive together go out together. Bun writes the commands of one task in
 * one system call, but every request is a task of its own, so each command was a write of its own,
 * which costs more than anything else about it. They wait for the end of the event loop's turn, by
 * which time every request that has arrived was started. In order, always.
 *
 * Every command has the same time to answer, with one timer for all of them. They time out in the
 * order they were sent, so only the oldest needs watching, and one that is answered leaves the list
 * at once: nothing of it is kept until its time is up.
 */
export function commands(timeoutMs: number): Run {
  let first: Waiting | undefined
  let last: Waiting | undefined
  let watching = false
  let unsent: Array<() => void> = []

  const flush = () => {
    const sending = unsent
    unsent = []
    for (const start of sending) start()
  }
  const leave = (one: Waiting) => {
    if (one.previous) one.previous.next = one.next
    else if (first === one) first = one.next
    else return // it left before (timed out, then answered)
    if (one.next) one.next.previous = one.previous
    else last = one.previous
    one.previous = undefined
    one.next = undefined
  }
  const watch = (ms: number) => {
    watching = true
    // the connection keeps the process running while an answer is due, not this
    setTimeout(check, ms).unref()
  }
  const check = () => {
    watching = false
    const now = performance.now()
    while (first && first.until <= now) {
      const late = first
      leave(late)
      late.fail(new Error(`redis: no answer within ${timeoutMs} ms`))
    }
    if (first) watch(Math.max(1, first.until - now))
  }

  return (send) =>
    new Promise((resolve, reject) => {
      const one: Waiting = {
        until: performance.now() + timeoutMs,
        fail: reject,
        previous: last,
        next: undefined,
      }
      if (last) last.next = one
      else first = one
      last = one
      if (!watching) watch(timeoutMs)
      const failed = (error: unknown) => {
        leave(one)
        reject(error)
      }
      if (unsent.length === 0) setImmediate(flush)
      unsent.push(() => {
        try {
          send().then((value) => {
            leave(one)
            resolve(value)
          }, failed)
        } catch (error) {
          failed(error)
        }
      })
    })
}

/** Runs a script with its keys and arguments. */
export type Script = (client: RedisClient, keys: string[], args: string[]) => Promise<unknown>

/**
 * A Lua script sent by its hash, so its text is not sent and read again for every request. A server
 * that does not know it yet (the first call, a restart, a failover) runs none of it and says so: it
 * is sent whole then, which also makes the server keep it. A server where the user may not run
 * `EVALSHA`, or a proxy without it, always gets the text.
 */
export function script(text: string): Script {
  const hash = new Bun.CryptoHasher('sha1').update(text).digest('hex')
  const textOnly = new WeakSet<RedisClient>()
  return async (client, keys, args) => {
    const rest = [String(keys.length), ...keys, ...args]
    if (!textOnly.has(client)) {
      try {
        return await client.send('EVALSHA', [hash, ...rest])
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/NOPERM|unknown command|unsupported command/i.test(message)) textOnly.add(client)
        else if (!message.includes('NOSCRIPT')) throw error
      }
    }
    return client.send('EVAL', [text, ...rest])
  }
}
