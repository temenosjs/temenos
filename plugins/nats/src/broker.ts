import {
  AckPolicy,
  DeliverPolicy,
  type JetStreamClient,
  type JetStreamManager,
  type JsMsg,
  jetstream,
  jetstreamManager,
  RetentionPolicy,
  type StoredMsg,
} from '@nats-io/jetstream'
import { type NatsConnection, headers as natsHeaders } from '@nats-io/transport-node'
import type {
  Backlog,
  BrokerMessage,
  BrokerOutcome,
  BrokerProvider,
  BrokerSubscription,
  DeadLetter,
} from 'temenos'

/** Settings of `natsBroker()`. */
export interface NatsBrokerSettings {
  /** The stream of every event of the system. */
  stream: string
  /** The stream of dead letters. */
  deadLetterStream: string
  /** Days messages are kept in the stream. */
  retentionDays: number
  /** Seconds in which a second publish of the same id is dropped. */
  duplicateWindowSeconds: number
  /** Seconds a delivery waits for its outcome before NATS delivers it again (a crashed instance). */
  ackWaitSeconds: number
  /**
   * Consumers per service of an ordered event (1 to 64): each handles its share of the keys one
   * message at a time, so this is how many keys progress at once. Default 8.
   */
  orderedPartitions?: number
}

/** Keys of ordered messages hash into this many subjects (`events.<topic>.k<nn>`), fixed. */
export const KEY_BUCKETS = 64

/** FNV-1a: the bucket of a key, the same in every service. */
export function bucketOf(key: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % KEY_BUCKETS
}

const bucketToken = (bucket: number) => `k${bucket.toString(16).padStart(2, '0')}`

/** The subject suffix of a message: none, or its key's bucket. */
const suffixOf = (message: BrokerMessage) =>
  message.key === undefined ? '' : `.${bucketToken(bucketOf(message.key))}`

/** The provider, with what the plugin needs to start and stop it. */
export interface NatsBroker extends BrokerProvider {
  /** Creates or updates the two streams. */
  start(): Promise<void>
  /** Stops every subscription. */
  stop(): Promise<void>
  /** Messages waiting for `group` on `topic`, summed over its consumers (age not known). */
  backlog(options: { topic: string; group: string }): Promise<Backlog>
}

const ns = (seconds: number) => Math.round(seconds * 1_000_000_000)
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const partitionsOf = (settings: NatsBrokerSettings) =>
  Math.min(KEY_BUCKETS, Math.max(1, Math.floor(settings.orderedPartitions ?? 8)))
const durableOf = (group: string, topic: string) =>
  `${group}__${topic}`.replace(/[^A-Za-z0-9_-]/g, '_')

/**
 * A broker on NATS JetStream (ADR-098): one stream for every event (`events.<topic>`), one durable
 * pull consumer per service and topic, shared by the service's instances. Redeliveries wait through
 * `nak(delay)`; a dead letter is copied to its own stream (`dlq.<group>.<topic>`) and `term()`ed.
 * Retrying it publishes to `retry.<group>.<topic>`, which only that group's consumer reads.
 */
export function natsBroker(nc: NatsConnection, settings: NatsBrokerSettings): NatsBroker {
  const js: JetStreamClient = jetstream(nc)
  let manager: JetStreamManager | undefined
  const jsm = async () => {
    manager ??= await jetstreamManager(nc)
    return manager
  }
  const subscriptions = new Set<{ stop(): Promise<void> }>()

  const ensureStream = async (name: string, subjects: string[], extra: Record<string, unknown>) => {
    const m = await jsm()
    const config = {
      name,
      subjects,
      retention: RetentionPolicy.Limits,
      duplicate_window: ns(settings.duplicateWindowSeconds),
      ...extra,
    }
    try {
      await m.streams.info(name)
      await m.streams.update(name, config)
    } catch {
      await m.streams.add(config)
    }
  }

  const letterOf = (stored: StoredMsg): DeadLetter => ({
    id: String(stored.seq),
    group: stored.header.get('Temenos-Group'),
    message: JSON.parse(decoder.decode(stored.data)) as BrokerMessage,
    attempts: Number(stored.header.get('Temenos-Attempts') || 1),
    reason: stored.header.get('Temenos-Reason'),
    failedAt: stored.time.toISOString(),
  })

  /** Dead letters oldest first, optionally of one group. */
  const letters = async (group: string | undefined): Promise<DeadLetter[]> => {
    const m = await jsm()
    const filter = group === undefined ? 'dlq.>' : `dlq.${group}.>`
    const out: DeadLetter[] = []
    let seq = 1
    for (;;) {
      let stored: StoredMsg | null = null
      try {
        stored = await m.direct.getMessage(settings.deadLetterStream, { seq, next_by_subj: filter })
      } catch {
        stored = null
      }
      if (!stored) break
      out.push(letterOf(stored))
      seq = stored.seq + 1
    }
    return out
  }

  const fetchLetter = async (id: string): Promise<StoredMsg | undefined> => {
    if (!/^\d+$/.test(id)) return undefined
    const m = await jsm()
    try {
      return (
        (await m.streams.getMessage(settings.deadLetterStream, { seq: Number(id) })) ?? undefined
      )
    } catch {
      return undefined
    }
  }

  return {
    async start() {
      await ensureStream(settings.stream, ['events.>', 'retry.>'], {
        max_age: ns(settings.retentionDays * 86_400),
      })
      await ensureStream(settings.deadLetterStream, ['dlq.>'], { allow_direct: true })
    },

    async stop() {
      await Promise.allSettled([...subscriptions].map((s) => s.stop()))
    },

    async publish(message) {
      await js.publish(
        `events.${message.topic}${suffixOf(message)}`,
        encoder.encode(JSON.stringify(message)),
        { msgID: message.id },
      )
    },

    async subscribe({ topic, group, prefetch, ordered }, handler): Promise<BrokerSubscription> {
      const m = await jsm()
      const durable = durableOf(group, topic)
      const limit = Math.max(1, prefetch)
      const running = new Set<Promise<void>>()
      const slots: Array<() => void> = []
      const free = () => slots.shift()?.()

      /** Creates or updates a durable consumer and starts pulling from it. */
      const open = async (name: string, subjects: string[], maxAckPending: number) => {
        const config = {
          durable_name: name,
          ack_policy: AckPolicy.Explicit,
          deliver_policy: DeliverPolicy.New,
          filter_subjects: subjects,
          ack_wait: ns(settings.ackWaitSeconds),
          // core decides when a message is dead; this only stops a message that never gets an outcome
          max_deliver: 50,
          max_ack_pending: maxAckPending,
        }
        try {
          await m.consumers.info(settings.stream, name)
          await m.consumers.update(settings.stream, name, {
            ack_wait: config.ack_wait,
            max_ack_pending: config.max_ack_pending,
            filter_subjects: subjects,
          })
        } catch {
          await m.consumers.add(settings.stream, config)
        }
        const consumer = await js.consumers.get(settings.stream, name)
        return consumer.consume({ max_messages: Math.min(limit, maxAckPending) })
      }

      const apply = async (msg: JsMsg, outcome: BrokerOutcome, message: BrokerMessage) => {
        if (outcome.type === 'ack') return void (await msg.ackAck().catch(() => msg.ack()))
        if (outcome.type === 'retry') return msg.nak(Math.max(0, outcome.delayMs))
        const h = natsHeaders()
        h.set('Temenos-Group', group)
        h.set('Temenos-Reason', outcome.reason.slice(0, 4000))
        h.set('Temenos-Attempts', String(msg.info.deliveryCount))
        await js.publish(`dlq.${group}.${topic}`, encoder.encode(JSON.stringify(message)), {
          headers: h,
          msgID: `${group}:${message.id}:${msg.info.streamSequence}`,
        })
        msg.term(outcome.reason.slice(0, 200))
      }

      const handle = async (msg: JsMsg) => {
        let message: BrokerMessage
        try {
          message = JSON.parse(decoder.decode(msg.data)) as BrokerMessage
        } catch {
          msg.term('not a temenos message')
          return
        }
        let outcome: BrokerOutcome
        try {
          outcome = await handler({ message, attempt: msg.info.deliveryCount })
        } catch {
          outcome = { type: 'retry', delayMs: 1000 }
        }
        try {
          await apply(msg, outcome, message)
        } catch {
          // no outcome reached the server: it delivers again after ack_wait
        }
      }

      type Pull = Awaited<ReturnType<typeof open>>
      const pulls: Pull[] = []
      if (ordered) {
        // one consumer per partition, one message in flight each: a nak(delay) keeps its place,
        // so the later messages of its keys wait (ADR-112)
        const partitions = partitionsOf(settings)
        for (let p = 0; p < partitions; p++) {
          const buckets = Array.from({ length: KEY_BUCKETS }, (_, b) => b).filter(
            (b) => b % partitions === p,
          )
          pulls.push(
            await open(
              `${durable}__p${p}`,
              buckets.flatMap((b) => [
                `events.${topic}.${bucketToken(b)}`,
                `retry.${group}.${topic}.${bucketToken(b)}`,
              ]),
              1,
            ),
          )
        }
      } else {
        pulls.push(
          await open(
            durable,
            [
              `events.${topic}`,
              `events.${topic}.*`,
              `retry.${group}.${topic}`,
              `retry.${group}.${topic}.*`,
            ],
            Math.max(1000, prefetch * 10),
          ),
        )
      }

      const loops = pulls.map((messages) =>
        (async () => {
          for await (const msg of messages) {
            while (running.size >= limit) await new Promise<void>((resolve) => slots.push(resolve))
            const work = handle(msg).finally(() => {
              running.delete(work)
              free()
            })
            running.add(work)
          }
        })(),
      )

      const sub = {
        async stop() {
          await Promise.all(pulls.map((messages) => messages.close().catch(() => undefined)))
          await Promise.all(loops.map((loop) => loop.catch(() => undefined)))
          while (running.size > 0) await Promise.allSettled([...running])
          subscriptions.delete(sub)
        },
      }
      subscriptions.add(sub)
      return { close: () => sub.stop() }
    },

    async backlog({ topic, group }) {
      const m = await jsm()
      const durable = durableOf(group, topic)
      const names = [durable, ...Array.from({ length: 64 }, (_, p) => `${durable}__p${p}`)]
      let pending = 0
      for (const name of names) {
        try {
          const info = await m.consumers.info(settings.stream, name)
          pending += info.num_pending + info.num_ack_pending
        } catch {
          // no such consumer (unordered, or fewer partitions)
          if (name !== durable) break
        }
      }
      return { pending, oldestAt: null }
    },

    async replay({ topic, since }, handler) {
      // an ordered consumer of its own: reads the stream without touching any group's consumer
      const consumer = await js.consumers.get(settings.stream, {
        filter_subjects: [`events.${topic}`, `events.${topic}.*`],
        ...(since
          ? { deliver_policy: DeliverPolicy.StartTime, opt_start_time: since.toISOString() }
          : { deliver_policy: DeliverPolicy.All }),
      })
      let count = 0
      try {
        for (;;) {
          const next = await consumer.next({ expires: 2000 })
          if (!next) return count
          await handler(JSON.parse(decoder.decode(next.data)) as BrokerMessage)
          count++
          if (next.info.pending === 0) return count
        }
      } finally {
        await consumer.delete().catch(() => undefined)
      }
    },

    async ping() {
      await nc.rtt()
    },

    deadLetters: {
      async list(options = {}) {
        return (await letters(options.group)).reverse().slice(0, options.limit ?? 100)
      },
      async count(options = {}) {
        return (await letters(options.group)).length
      },
      async retry(id) {
        const stored = await fetchLetter(id)
        if (!stored) return false
        const letter = letterOf(stored)
        await js.publish(
          `retry.${letter.group}.${letter.message.topic}${suffixOf(letter.message)}`,
          encoder.encode(JSON.stringify(letter.message)),
          { msgID: `retry:${id}:${letter.message.id}` },
        )
        await (await jsm()).streams.deleteMessage(settings.deadLetterStream, Number(id))
        return true
      },
      async discard(id) {
        if (!(await fetchLetter(id))) return false
        return (await jsm()).streams.deleteMessage(settings.deadLetterStream, Number(id))
      },
    },
  }
}
