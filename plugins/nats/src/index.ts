import { connect, type NatsConnection } from '@nats-io/transport-node'
import { Broker, definePlugin, t } from 'temenos'
import { type NatsBroker, natsBroker } from './broker'
import { serversOf } from './servers'

export { type NatsBroker, type NatsBrokerSettings, natsBroker } from './broker'

/** Options of `nats()`. */
export interface NatsOptions {
  /** Server addresses, comma-separated (`nats://user:pass@host:4222`). Default: `NATS_URL`. */
  servers?: string
  /** The stream of every event of the system. Default `'TEMENOS'`. */
  stream?: string
  /** The stream of dead letters. Default `'TEMENOS_DLQ'`. */
  deadLetterStream?: string
  /** Days messages are kept. Default 7. */
  retentionDays?: number
  /** Seconds in which a second publish of the same id is dropped. Default 120. */
  duplicateWindowSeconds?: number
  /** Seconds before a delivery with no outcome (a crashed instance) is delivered again. Default 60. */
  ackWaitSeconds?: number
  /**
   * Consumers per service of an ordered event (`event(…, { ordered: true })`), 1 to 64: each
   * handles its share of the keys one message at a time. Default 8.
   */
  orderedPartitions?: number
}

interface State {
  connection?: NatsConnection
  broker?: NatsBroker
  start?: () => Promise<NatsBroker>
}

const booted = new WeakMap<object, State>()

/**
 * Carries events between the services of a system on NATS JetStream: the default for production
 * (server 2.12 or later). Each service gets a durable consumer per event it listens to, shared by
 * its instances; dead letters go to a stream of their own.
 *
 * @example
 * // services/loans/src/app.ts
 * import { nats } from '@temenosjs/nats'
 *
 * export const app = createApp({ service: { name: 'loans' } })
 *   .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
 *   .use(nats())
 *   .use(loanModule)
 */
export const nats = definePlugin({
  name: 'nats',
  temenos: '^1',
  provides: Broker,
  env: { NATS_URL: t.Optional(t.String({ minLength: 1 })) },
  options: t.Object({
    servers: t.Optional(t.String({ minLength: 1 })),
    stream: t.String({ default: 'TEMENOS', pattern: '^[A-Za-z0-9_-]+$' }),
    deadLetterStream: t.String({ default: 'TEMENOS_DLQ', pattern: '^[A-Za-z0-9_-]+$' }),
    retentionDays: t.Number({ default: 7, minimum: 1 }),
    duplicateWindowSeconds: t.Number({ default: 120, minimum: 1 }),
    ackWaitSeconds: t.Number({ default: 60, minimum: 1 }),
    orderedPartitions: t.Integer({ default: 8, minimum: 1, maximum: 64 }),
  }),
  setup: ({ provide, options, env, app }) => {
    const { servers, credentials } = serversOf(
      options.servers ?? env.NATS_URL ?? 'nats://localhost:4222',
    )
    const state: State = {}
    booted.set(app, state)
    let ready: Promise<NatsBroker> | undefined
    const broker = () => {
      ready ??= (async () => {
        const connection = await connect({ servers, name: 'temenos', ...credentials })
        state.connection = connection
        state.broker = natsBroker(connection, {
          stream: options.stream,
          deadLetterStream: options.deadLetterStream,
          retentionDays: options.retentionDays,
          duplicateWindowSeconds: options.duplicateWindowSeconds,
          ackWaitSeconds: options.ackWaitSeconds,
          orderedPartitions: options.orderedPartitions,
        })
        await state.broker.start()
        return state.broker
      })()
      ready.catch(() => {
        ready = undefined
      })
      return ready
    }
    // the connection opens in onStart; every call waits for it (and retries it after a failure)
    provide(Broker, {
      publish: async (message) => (await broker()).publish(message),
      subscribe: async (options, handler) => (await broker()).subscribe(options, handler),
      ping: async () => (await broker()).ping(),
      backlog: async (o) => (await broker()).backlog(o),
      deadLetters: {
        list: async (o) => (await broker()).deadLetters.list(o),
        count: async (o) => (await broker()).deadLetters.count(o),
        retry: async (id) => (await broker()).deadLetters.retry(id),
        discard: async (id) => (await broker()).deadLetters.discard(id),
      },
    })
    state.start = broker
  },
  onStart: async ({ app }) => {
    await booted.get(app)?.start?.()
  },
  health: async ({ app }) => {
    const state = booted.get(app)
    if (!state?.broker) throw new Error('not connected to NATS')
    await state.broker.ping()
  },
  onStop: async ({ app }) => {
    const state = booted.get(app)
    await state?.broker?.stop()
    await state?.connection?.drain().catch(() => undefined)
  },
})
