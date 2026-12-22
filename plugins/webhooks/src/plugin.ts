import { randomUUID } from 'node:crypto'
import {
  cron,
  currentEvent,
  currentTenant,
  type Duration,
  definePlugin,
  type EventDefinition,
  logger,
  on,
  provider,
  runWithContext,
} from 'temenos'
import { encrypt } from 'temenos/crypto'
import { toMs } from './duration'
import { createEngine, newDelivery, WebhookEndpointDisabled } from './engine'
import { type WebhookEvent, webhookEvent } from './events'
import { Webhooks, type WebhooksRuntime } from './runtime'
import type { WebhookStore } from './store'

/** Waits between tries: the schedule the Standard Webhooks spec recommends, ten tries in three days. */
const RETRY: readonly Duration[] = ['5s', '5m', '30m', '2h', '5h', '10h', '14h', '20h', '24h']
/** How often an instance looks for deliveries that have become due. */
const TICK_MS = 5_000

/** Options of `webhooks()`. */
export interface WebhooksOptions {
  /** Where endpoints and deliveries are kept: `drizzleWebhookStore(db, tables)`. */
  store: WebhookStore
  /**
   * What customers can receive: your events, as they are or described with `webhookEvent()`. Every
   * `emit` of one is sent to the endpoints of the tenant it was emitted in (or of `owner`).
   */
  events: readonly (EventDefinition | WebhookEvent)[]
  /**
   * Waits between the tries of a delivery; one more try than waits. Default: 5 s, 5 min, 30 min,
   * 2 h, 5 h, 10 h, 14 h, 20 h and 24 h, so ten tries in about three days.
   */
  retry?: readonly Duration[]
  /** How long an endpoint may take to answer. Default `'15s'`, at most `'60s'`. */
  timeout?: Duration
  /** Requests one instance has open at a time. Default 50. */
  concurrency?: number
  /** Of those, how many to one endpoint, so a slow one does not hold up the others. Default 5. */
  concurrencyPerEndpoint?: number
  /** Endpoints one owner may have. Default 20. */
  maxEndpoints?: number
  /**
   * Switches an endpoint off, and emits `WebhookEndpointDisabled`, once every delivery to it has
   * failed for this long. Default `'5d'`; `false` never does.
   */
  disableAfter?: Duration | false
  /** How long finished deliveries stay in the log. Default `'30d'`. */
  keepFor?: Duration
  /**
   * Allows `http://` and addresses inside your own network (`localhost`, `10.0.0.0/8`, cloud
   * metadata). Endpoint addresses come from customers, so allowing it in production lets them reach
   * your internal services. Default: only when `NODE_ENV` is `development` or `test`.
   */
  allowInternal?: boolean
  /**
   * Whether this instance sends deliveries. `false` on web servers leaves it to your workers.
   * Default: `true`, except when `NODE_ENV` is `test`, where `deliverWebhooks()` sends them.
   */
  deliver?: boolean
  /** The `User-Agent` header. Default `'Temenos-Webhooks/1'`. */
  userAgent?: string
}

const whole = (value: number, name: string): number => {
  if (!Number.isInteger(value) || value < 1)
    throw new Error(`webhooks(): ${name} must be a whole number from 1, got ${value}.`)
  return value
}

/** The CLI loads the app to look at it, and must not send anything. */
const inspecting = () =>
  (globalThis as Record<symbol, unknown>)[Symbol.for('temenos.inspecting')] === true

/** Stores one delivery per endpoint that wants this event. Safe to run twice for one event. */
async function deliverEvent(spec: WebhookEvent, payload: unknown): Promise<void> {
  const answer = spec.owner ? await spec.owner(payload as never) : currentTenant()
  if (answer === undefined || answer === null) {
    if (!spec.owner)
      logger.error(
        `webhook '${spec.name}' was sent to nobody: the event was emitted outside a tenant. Say whose it is: webhookEvent(${spec.event.name}, { owner: (payload) => ... }).`,
      )
    return
  }
  const { store, wake } = provider(Webhooks)
  const owners = [...new Set(typeof answer === 'string' ? [answer] : answer)]
  const endpoints = (await Promise.all(owners.map((owner) => store.listEndpoints(owner))))
    .flat()
    .filter((e) => e.disabledAt === null && (e.events.length === 0 || e.events.includes(spec.name)))
  if (endpoints.length === 0) return
  const message = {
    id: `msg_${(currentEvent()?.id ?? randomUUID()).replaceAll('-', '')}`,
    type: spec.name,
    data: spec.data ? await spec.data(payload as never) : payload,
    at: new Date(),
  }
  await store.insertDeliveries(endpoints.map((endpoint) => newDelivery(endpoint, message)))
  wake()
}

/**
 * Outgoing webhooks: your customers register an address and receive your app's events there. Each
 * delivery is signed (Standard Webhooks), retried for three days, kept in a log and never sent to
 * an address inside your network. List the events customers may receive; every `emit` of one
 * reaches the endpoints of the tenant it happened in. Needs `ENCRYPTION_KEY`, which encrypts the
 * signing secrets.
 *
 * Endpoints are managed with `webhookEndpoints` in your own code, or by customers over HTTP with
 * `webhookRoutes()`.
 *
 * @example
 * // src/app.ts
 * import { webhookRoutes, webhooks } from '@temenosjs/webhooks'
 * import { drizzleWebhookStore } from '@temenosjs/webhooks/drizzle'
 *
 * const store = drizzleWebhookStore(db, { endpoints: webhookEndpointRows, deliveries: webhookDeliveryRows })
 *
 * export const app = createApp({ tenant })
 *   .use(drizzle(db, { outbox: outboxEvents }))
 *   .use(webhooks({ store, events: [LoanCreated, FinePaid] }))
 *   .use(webhookRoutes('/webhooks', { role: 'admin' }))
 */
export function webhooks(options: WebhooksOptions) {
  const env = process.env.NODE_ENV
  const events = options.events.map((e) =>
    'schema' in e ? webhookEvent(e as EventDefinition) : (e as WebhookEvent),
  )
  const names = new Set<string>()
  for (const { name } of events) {
    if (names.has(name))
      throw new Error(
        `webhooks(): two events are named '${name}'. Give one its own name: webhookEvent(${name}, { name: '...' }).`,
      )
    names.add(name)
  }
  const { store } = options
  const allowInternal = options.allowInternal ?? (env === 'development' || env === 'test')
  const timeoutMs = toMs(options.timeout ?? '15s', 'timeout')
  if (timeoutMs < 1 || timeoutMs > 60_000)
    throw new Error("webhooks(): timeout must be longer than zero and at most '60s'.")
  const keepMs = toMs(options.keepFor ?? '30d', 'keepFor')
  const engine = createEngine({
    store,
    retryMs: (options.retry ?? RETRY).map((wait) => toMs(wait, 'retry')),
    timeoutMs,
    concurrency: whole(options.concurrency ?? 50, 'concurrency'),
    perEndpoint: whole(options.concurrencyPerEndpoint ?? 5, 'concurrencyPerEndpoint'),
    disableAfterMs:
      options.disableAfter === false ? null : toMs(options.disableAfter ?? '5d', 'disableAfter'),
    allowInternal,
    userAgent: options.userAgent ?? 'Temenos-Webhooks/1',
  })

  let app: object | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let looking: Promise<void> | undefined
  let again = false

  /** Looks for due deliveries, one look at a time; a call during a look makes it look once more. */
  const look = (): void => {
    if (!timer || !app) return
    if (looking) {
      again = true
      return
    }
    again = false
    // a context of its own: never the transaction or the tenant of whoever woke it
    looking = runWithContext(app, async () => {
      await engine.fill(logger)
    })
      .catch((error: unknown) => {
        logger.error('could not look for webhooks to send; trying again shortly', { err: error })
      })
      .finally(() => {
        looking = undefined
        if (again) look()
      })
  }
  engine.onFree = look

  const runtime: WebhooksRuntime = {
    store,
    events,
    allowInternal,
    maxEndpoints: whole(options.maxEndpoints ?? 20, 'maxEndpoints'),
    wake: look,
    drain: () => engine.drain(logger),
  }

  return definePlugin({
    name: 'webhooks',
    temenos: '^1',
    provides: Webhooks,
    events: { WebhookEndpointDisabled },
    jobs: [
      ...events.map((spec) =>
        on(spec.event, (payload: unknown) => deliverEvent(spec, payload), {
          name: `webhooks:${spec.name}`,
        }),
      ),
      cron('webhooks-cleanup', '41 * * * *', async () => {
        await store.deleteFinishedDeliveries(new Date(Date.now() - keepMs))
      }),
    ],
    setup: ({ provide }) => {
      encrypt('check') // a missing ENCRYPTION_KEY stops the app now, not the first customer
      provide(Webhooks, runtime)
    },
    onStart: (ctx) => {
      if (inspecting() || !(options.deliver ?? env !== 'test')) return
      app = ctx.app
      timer = setInterval(look, TICK_MS)
      timer.unref?.()
      // what a restart left behind, once every plugin has started
      setTimeout(look, 0)
    },
    onStop: async () => {
      if (timer) clearInterval(timer)
      timer = undefined
      await looking
      await engine.idle()
    },
  })()
}
