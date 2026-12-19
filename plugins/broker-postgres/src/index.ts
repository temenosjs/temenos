import { SQL } from 'bun'
import { Broker, definePlugin, t } from 'temenos'
import { type PostgresBroker, postgresBroker } from './broker'

export {
  type BrokerLog,
  type PostgresBroker,
  type PostgresBrokerSettings,
  postgresBroker,
} from './broker'

/** Options of `brokerPostgres()`. */
export interface BrokerPostgresOptions {
  /**
   * The connection string of the database every service of the system shares for messages. Not a
   * service's own database: the broker is one place all services reach.
   */
  url: string
  /** The schema the broker creates and owns. Default `'temenos_broker'`. */
  schema?: string
  /** Most connections, plus one that listens for new messages. Default 10. */
  max?: number
  /** How often an idle subscription looks for due messages, in ms (new messages wake it at once). Default 1000. */
  pollMs?: number
  /** How long a delivery is reserved for the instance handling it, in seconds. Default 60. */
  leaseSeconds?: number
  /** Days messages are kept, and duplicate ids dropped. Default 7. */
  retentionDays?: number
}

const booted = new WeakMap<object, { sql: SQL; broker: PostgresBroker }>()

/**
 * Carries events between the services of a system on Postgres, with no other infrastructure: for
 * small systems (about 1,000 events per second), local development and tests. Use `@temenosjs/nats`
 * above that. Every service points at the same database; the broker creates its tables in its own
 * schema on start.
 *
 * @example
 * // services/loans/src/app.ts
 * import { brokerPostgres } from '@temenosjs/broker-postgres'
 *
 * export const app = createApp({ service: { name: 'loans' } })
 *   .use(drizzle(db, { outbox: outboxEvents, inbox: inboxMessages }))
 *   .use(brokerPostgres({ url: env.BROKER_DATABASE_URL }))
 *   .use(loanModule)
 */
export const brokerPostgres = definePlugin({
  name: 'broker-postgres',
  temenos: '^1',
  provides: Broker,
  options: t.Object({
    url: t.String({ minLength: 1 }),
    schema: t.String({ default: 'temenos_broker', pattern: '^[a-z_][a-z0-9_]{0,40}$' }),
    max: t.Number({ default: 10, minimum: 1 }),
    pollMs: t.Number({ default: 1000, minimum: 50 }),
    leaseSeconds: t.Number({ default: 60, minimum: 1 }),
    retentionDays: t.Number({ default: 7, minimum: 1 }),
  }),
  setup: ({ provide, options, app, logger }) => {
    let broker: PostgresBroker | undefined
    const sql = new SQL({
      url: options.url,
      max: options.max,
      // a connection that drops (Postgres restarted): said once, as JSON, until it is back
      onclose: (error) => broker?.connectionClosed(error),
    })
    broker = postgresBroker(sql, {
      schema: options.schema,
      pollMs: options.pollMs,
      leaseSeconds: options.leaseSeconds,
      retentionDays: options.retentionDays,
      logger,
    })
    booted.set(app, { sql, broker })
    provide(Broker, broker)
  },
  onStart: async ({ app }) => {
    await booted.get(app)?.broker.start()
  },
  health: async ({ app }) => {
    await booted.get(app)?.broker.ping()
  },
  onStop: async ({ app }) => {
    const running = booted.get(app)
    if (!running) return
    await running.broker.stop()
    await running.sql.close()
  },
})
