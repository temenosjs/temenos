import type {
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
  /** Makes `publish` and `ping` fail until `up()` (a broker outage). */
  down(): void
  /** Ends an outage started with `down()`. */
  up(): void
}

interface Pending {
  message: BrokerMessage
  attempt: number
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

  const groupOf = (topic: string, name: string): Group => {
    let groups = topics.get(topic)
    if (!groups) {
      groups = new Map()
      topics.set(topic, groups)
    }
    let group = groups.get(name)
    if (!group) {
      group = { queue: [], consumers: [], next: 0 }
      groups.set(name, group)
    }
    return group
  }

  const copy = (message: BrokerMessage): BrokerMessage => JSON.parse(JSON.stringify(message))

  const pump = (topic: string, name: string, group: Group) => {
    while (group.queue.length > 0) {
      const open = group.consumers.filter((c) => !c.closed && c.active < c.prefetch)
      if (open.length === 0) return
      const consumer = open[group.next++ % open.length] as Consumer
      const pending = group.queue.shift() as Pending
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
          const timer = setTimeout(
            () => {
              timers.delete(timer)
              group.queue.push({ message: pending.message, attempt: pending.attempt + 1 })
              pump(topic, name, group)
            },
            Math.max(0, outcome.delayMs),
          )
          timers.add(timer)
        } else if (outcome.type === 'dead') {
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
      for (const [name, group] of topics.get(message.topic) ?? []) {
        group.queue.push({ message: stored, attempt: 1 })
        pump(message.topic, name, group)
      }
    },
    async subscribe({ topic, group: name, prefetch }, handler): Promise<BrokerSubscription> {
      const group = groupOf(topic, name)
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
        group.queue.push({ message: letter.message, attempt: 1 })
        pump(letter.message.topic, letter.group, group)
        return true
      },
      async discard(id) {
        return dead.delete(id)
      },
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
  }
}
