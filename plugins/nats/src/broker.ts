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
}

/** The provider, with what the plugin needs to start and stop it. */
export interface NatsBroker extends BrokerProvider {
  /** Creates or updates the two streams. */
  start(): Promise<void>
  /** Stops every subscription. */
  stop(): Promise<void>
}

const ns = (seconds: number) => Math.round(seconds * 1_000_000_000)
const encoder = new TextEncoder()
const decoder = new TextDecoder()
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
  const open = new Set<{ stop(): Promise<void> }>()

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
      await Promise.allSettled([...open].map((s) => s.stop()))
    },

    async publish(message) {
      await js.publish(`events.${message.topic}`, encoder.encode(JSON.stringify(message)), {
        msgID: message.id,
      })
    },

    async subscribe({ topic, group, prefetch }, handler): Promise<BrokerSubscription> {
      const m = await jsm()
      const durable = durableOf(group, topic)
      const config = {
        durable_name: durable,
        ack_policy: AckPolicy.Explicit,
        deliver_policy: DeliverPolicy.New,
        filter_subjects: [`events.${topic}`, `retry.${group}.${topic}`],
        ack_wait: ns(settings.ackWaitSeconds),
        // core decides when a message is dead; this only stops a message that never gets an outcome
        max_deliver: 50,
        max_ack_pending: Math.max(1000, prefetch * 10),
      }
      try {
        await m.consumers.info(settings.stream, durable)
        await m.consumers.update(settings.stream, durable, {
          ack_wait: config.ack_wait,
          max_ack_pending: config.max_ack_pending,
        })
      } catch {
        await m.consumers.add(settings.stream, config)
      }
      const consumer = await js.consumers.get(settings.stream, durable)
      const limit = Math.max(1, prefetch)
      const messages = await consumer.consume({ max_messages: limit })
      const running = new Set<Promise<void>>()
      let slot: (() => void) | undefined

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

      const loop = (async () => {
        for await (const msg of messages) {
          while (running.size >= limit) await new Promise<void>((resolve) => (slot = resolve))
          const work = handle(msg).finally(() => {
            running.delete(work)
            slot?.()
          })
          running.add(work)
        }
      })()

      const sub = {
        async stop() {
          await messages.close().catch(() => undefined)
          await loop.catch(() => undefined)
          while (running.size > 0) await Promise.allSettled([...running])
          open.delete(sub)
        },
      }
      open.add(sub)
      return { close: () => sub.stop() }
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
          `retry.${letter.group}.${letter.message.topic}`,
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
