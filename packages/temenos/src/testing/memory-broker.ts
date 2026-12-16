import type {
  Backlog,
  BrokerDelivery,
  BrokerMessage,
  BrokerOutcome,
  BrokerProvider,
  BrokerSubscription,
  DeadLetter,
} from '../plugins/contracts'

/** Options of `memoryBroker()`. */
export interface MemoryBrokerOptions {
  /** Ids remembered to drop a second publish of the same message. Default 10 000. */
  dedupSize?: number
}

/** What `memoryBroker()` adds to the contract, for tests. */
export interface MemoryBroker extends BrokerProvider {
  /** Every message published (duplicates dropped), oldest first; optionally of one topic. */
  published(topic?: string): BrokerMessage[]
  /** Resolves once no delivery is running or waiting (redeliveries with a delay included). */
  settle(): Promise<void>
  /** Messages waiting for `group` on `topic`, handed out or not. */
  backlog(options: { topic: string; group: string }): Promise<Backlog>
  /** Makes `publish` and `ping` fail until `up()` (a broker outage). */
  down(): void
  /** Ends an outage started with `down()`. */
  up(): void
  /**
   * Delivers messages already published once more to every group (a duplicate delivery, as after
   * a lost acknowledgement): every message, or those `which` picks. Returns how many.
   */
  redeliver(which?: (message: BrokerMessage) => boolean): number
  /** Keeps messages published from now on from being delivered until `release()`. */
  hold(): void
  /**
   * Delivers the messages kept since `hold()`: in the order they were published, or `'reverse'`
   * (out-of-order delivery). Returns how many.
   */
  release(options?: { order?: 'published' | 'reverse' }): number
}

interface Pending {
  message: BrokerMessage
  attempt: number
  /** When it was published, for `backlog`. */
  at: number
}

interface Consumer {
  readonly handler: (delivery: BrokerDelivery) => Promise<BrokerOutcome>
  readonly prefetch: number
  active: number
  closed: boolean
  readonly running: Set<Promise<void>>
}

interface Group {
  readonly queue: Pending[]
  readonly consumers: Consumer[]
  next: number
  /** Deliver messages of one key one at a time (an ordered subscription). */
  ordered: boolean
  /** Keys with a message running or waiting to be redelivered (ordered groups). */
  readonly held: Set<string>
  /** Messages handed out and not settled yet, for `backlog`. */
  readonly out: Set<Pending>
}

/**
 * A broker in this process's memory, for tests and for several apps in one process (a system test).
 * Implements the whole `Broker` contract: groups, de-duplication, delayed redelivery and a
 * dead-letter queue. Nothing survives a restart; never use it in production.
 *
 * @example
 * import { Broker } from 'temenos'
 * import { memoryBroker, testApp } from 'temenos/testing'
 *
 * const broker = memoryBroker()
 * const loans = testApp(loansApp, { overrides: [[Broker, broker]] })
 * const notifications = testApp(notificationsApp, { overrides: [[Broker, broker]] })
 * await loans.client.loans.post({ bookId: 'b1' })
 * await broker.settle()
 */
export function memoryBroker(options: MemoryBrokerOptions = {}): MemoryBroker {
  const dedupSize = Math.max(1, options.dedupSize ?? 10_000)
  const seen = new Set<string>()
  const log: BrokerMessage[] = []
  /** topic → group → state */
  const topics = new Map<string, Map<string, Group>>()
  const dead = new Map<string, DeadLetter>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let isDown = false
  let holding: BrokerMessage[] | undefined

  const groupOf = (topic: string, name: string): Group => {
    let groups = topics.get(topic)
    if (!groups) {
      groups = new Map()
      topics.set(topic, groups)
    }
    let group = groups.get(name)
    if (!group) {
      group = { queue: [], consumers: [], next: 0, ordered: false, held: new Set(), out: new Set() }
      groups.set(name, group)
    }
    return group
  }

  const copy = (message: BrokerMessage): BrokerMessage => JSON.parse(JSON.stringify(message))

  /** The next message that may go out: in an ordered group, the first whose key is not held. */
  const take = (group: Group): Pending | undefined => {
    const at = group.ordered
      ? group.queue.findIndex((p) => p.message.key === undefined || !group.held.has(p.message.key))
      : group.queue.length > 0
        ? 0
        : -1
    if (at < 0) return undefined
    const [pending] = group.queue.splice(at, 1)
    if (group.ordered && pending?.message.key !== undefined) group.held.add(pending.message.key)
    return pending
  }

  const release = (group: Group, pending: Pending) => {
    group.out.delete(pending)
    if (pending.message.key !== undefined) group.held.delete(pending.message.key)
  }

  const pump = (topic: string, name: string, group: Group) => {
    while (group.queue.length > 0) {
      const open = group.consumers.filter((c) => !c.closed && c.active < c.prefetch)
      if (open.length === 0) return
      const pending = take(group)
      if (!pending) return
      const consumer = open[group.next++ % open.length] as Consumer
      group.out.add(pending)
      consumer.active++
      const run = (async () => {
        let outcome: BrokerOutcome
        try {
          outcome = await consumer.handler({
            message: copy(pending.message),
            attempt: pending.attempt,
          })
        } catch {
          outcome = { type: 'retry', delayMs: 100 }
        }
        if (outcome.type === 'retry') {
          // an ordered key stays held while it waits, and goes back in front of its later messages
          const timer = setTimeout(
            () => {
              timers.delete(timer)
              release(group, pending)
              const again = {
                message: pending.message,
                attempt: pending.attempt + 1,
                at: pending.at,
              }
              if (group.ordered) group.queue.unshift(again)
              else group.queue.push(again)
              pump(topic, name, group)
            },
            Math.max(0, outcome.delayMs),
          )
          timers.add(timer)
          return
        }
        release(group, pending)
        if (outcome.type === 'dead') {
          const id = `${name}:${pending.message.id}`
          dead.set(id, {
            id,
            group: name,
            message: pending.message,
            attempts: pending.attempt,
            reason: outcome.reason,
            failedAt: new Date().toISOString(),
          })
        }
      })()
      consumer.running.add(run)
      void run.finally(() => {
        consumer.running.delete(run)
        consumer.active--
        pump(topic, name, group)
      })
    }
  }

  const enqueue = (message: BrokerMessage) => {
    for (const [name, group] of topics.get(message.topic) ?? []) {
      group.queue.push({ message, attempt: 1, at: Date.now() })
      pump(message.topic, name, group)
    }
  }

  const busy = () => {
    if (timers.size > 0) return true
    for (const groups of topics.values())
      for (const group of groups.values()) {
        if (group.consumers.some((c) => c.running.size > 0)) return true
        if (group.queue.length > 0 && group.consumers.some((c) => !c.closed)) return true
      }
    return false
  }

  const deadList = (group?: string) =>
    [...dead.values()].filter((d) => group === undefined || d.group === group).reverse()

  return {
    async publish(message) {
      if (isDown) throw new Error('memory broker is down')
      if (seen.has(message.id)) return
      seen.add(message.id)
      if (seen.size > dedupSize) {
        const oldest = seen.values().next()
        if (!oldest.done) seen.delete(oldest.value)
      }
      const stored = copy(message)
      log.push(stored)
      if (holding) holding.push(stored)
      else enqueue(stored)
    },
    async subscribe(
      { topic, group: name, prefetch, ordered },
      handler,
    ): Promise<BrokerSubscription> {
      const group = groupOf(topic, name)
      if (ordered) group.ordered = true
      const consumer: Consumer = {
        handler,
        prefetch: Math.max(1, prefetch),
        active: 0,
        closed: false,
        running: new Set(),
      }
      group.consumers.push(consumer)
      queueMicrotask(() => pump(topic, name, group))
      return {
        async close() {
          consumer.closed = true
          const at = group.consumers.indexOf(consumer)
          if (at >= 0) group.consumers.splice(at, 1)
          while (consumer.running.size > 0) await Promise.allSettled([...consumer.running])
        },
      }
    },
    async ping() {
      if (isDown) throw new Error('memory broker is down')
    },
    async backlog({ topic, group: name }) {
      const group = topics.get(topic)?.get(name)
      const waiting = group ? [...group.queue, ...group.out] : []
      const oldest = Math.min(...waiting.map((p) => p.at))
      return {
        pending: waiting.length,
        oldestAt: waiting.length > 0 ? new Date(oldest) : null,
      }
    },
    deadLetters: {
      async list(options = {}) {
        return deadList(options.group).slice(0, options.limit ?? 100)
      },
      async count(options = {}) {
        return deadList(options.group).length
      },
      async retry(id) {
        const letter = dead.get(id)
        if (!letter) return false
        dead.delete(id)
        const group = groupOf(letter.message.topic, letter.group)
        group.queue.push({ message: letter.message, attempt: 1, at: Date.now() })
        pump(letter.message.topic, letter.group, group)
        return true
      },
      async discard(id) {
        return dead.delete(id)
      },
    },
    async replay({ topic, since }, handler) {
      const messages = log.filter(
        (m) => m.topic === topic && (!since || Date.parse(m.occurredAt) >= since.getTime()),
      )
      for (const message of messages) await handler(copy(message))
      return messages.length
    },
    published(topic) {
      return log.filter((m) => topic === undefined || m.topic === topic).map(copy)
    },
    async settle() {
      while (busy()) await new Promise((resolve) => setTimeout(resolve, 5))
    },
    down() {
      isDown = true
    },
    up() {
      isDown = false
    },
    redeliver(which) {
      const chosen = log.filter((m) => which === undefined || which(copy(m)))
      for (const message of chosen) enqueue(message)
      return chosen.length
    },
    hold() {
      holding ??= []
    },
    release(options = {}) {
      const kept = holding ?? []
      holding = undefined
      const order = options.order === 'reverse' ? [...kept].reverse() : kept
      for (const message of order) enqueue(message)
      return kept.length
    },
  }
}
