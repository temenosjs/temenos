import { type Channel, type ChannelModel, type ConfirmChannel, connect } from 'amqplib'
import { definePlugin, type JobRetry, type JobRun, Queue, t } from 'temenos'
import { retryDelayMs, TIERS } from './retry'

/** A message due in less than this is delivered now. */
const IMMEDIATE_MS = 250

/** What a message body holds: the payload may be any JSON value. */
interface Body {
  job: string
  payload: unknown
  /** When it may run, ms since the epoch. */
  due?: number
  /** 1 for the first run. */
  attempt: number
  retry?: JobRetry
}

interface State {
  model?: ChannelModel
  publish?: ConfirmChannel
  consume?: Channel
  connected: boolean
  stopping: boolean
  /** Handlers by job name; consumers are (re)started from this after every reconnect. */
  consumers: Map<
    string,
    { handler: (payload: unknown, run?: JobRun) => unknown; retry?: JobRetry | undefined }
  >
  asserted: Set<string>
  tags: string[]
  inflight: Set<Promise<unknown>>
  ready?: Promise<void>
  close?: () => Promise<void>
  start?: () => Promise<void>
}

const states = new WeakMap<object, State>()

/**
 * Runs `job()`s on RabbitMQ: durable queues, delayed jobs, retries, and a job spread over every
 * instance. The connection is read from `RABBITMQ_URL` (`amqp://user:pass@host:5672`) and recovers by
 * itself when the broker restarts. Add it before the modules that define jobs.
 *
 * - **Delay.** RabbitMQ cannot hold a message for a given time, so `delay` and `at` use a ladder of
 *   wait queues (1 s up to 24 h): a message sits in the longest one that fits, then a router in the
 *   plugin sends it on when it is due. Timing is accurate to about a second.
 * - **Retries.** A failed job is sent again after its backoff; when its attempts are used up it is
 *   rejected, so a dead-letter exchange set on the queue (`<prefix>.<job>`) receives it.
 * - **No `cancel` and no cron.** RabbitMQ cannot take a waiting message back by key, so `queue.cancel`
 *   throws. It has no scheduler either, so `cron()` runs on a timer behind the database lock.
 *
 * @example
 * // src/app.ts
 * import { rabbitmq } from '@temenosjs/rabbitmq'
 *
 * export const app = createApp().use(rabbitmq()).use(loanModule) // RABBITMQ_URL
 */
export const rabbitmq = definePlugin({
  name: 'rabbitmq',
  temenos: '^1',
  provides: Queue,
  options: t.Object({
    url: t.Optional(t.String({ minLength: 1 })),
    /** Put before every queue name, to share one broker between apps. Default `'temenos'`. */
    prefix: t.String({ default: 'temenos', minLength: 1 }),
    /** Jobs one instance runs at the same time. Default 5. */
    concurrency: t.Number({ default: 5, minimum: 1 }),
  }),
  env: { RABBITMQ_URL: t.Optional(t.String({ minLength: 1, secret: true })) },
  setup: ({ provide, options, env, logger, app }) => {
    const url = options.url ?? env.RABBITMQ_URL
    if (!url) {
      throw new Error(
        'rabbitmq(): no connection string. Pass rabbitmq({ url }) or set the RABBITMQ_URL environment variable.',
      )
    }
    const state: State = {
      connected: false,
      stopping: false,
      consumers: new Map(),
      asserted: new Set(),
      tags: [],
      inflight: new Set(),
    }
    states.set(app, state)
    const workQueue = (job: string) => `${options.prefix}.${job}`
    const tierQueue = (ms: number) => `${options.prefix}.wait.${ms}`
    const dueQueue = `${options.prefix}.due`

    const send = (queue: string, body: Body): Promise<void> =>
      new Promise((resolve, reject) => {
        const channel = state.publish
        if (!channel) return reject(new Error('rabbitmq: not connected'))
        channel.sendToQueue(
          queue,
          Buffer.from(JSON.stringify(body)),
          { persistent: true, contentType: 'application/json' },
          (error) => (error ? reject(error) : resolve()),
        )
      })

    const assertWork = async (job: string) => {
      const queue = workQueue(job)
      if (state.asserted.has(queue)) return
      await state.publish?.assertQueue(queue, { durable: true })
      state.asserted.add(queue)
    }

    /** Sends a message to its job's queue now, or into the delay ladder if it is not due yet. */
    const route = async (body: Body) => {
      const remaining = (body.due ?? 0) - Date.now()
      if (remaining <= IMMEDIATE_MS) {
        await assertWork(body.job)
        return send(workQueue(body.job), body)
      }
      const tier = [...TIERS].reverse().find((ms) => ms <= remaining) ?? TIERS[0]
      return send(tierQueue(tier as number), body)
    }

    const run = async (message: { content: Buffer }, ch: Channel, raw: never) => {
      let body: Body
      try {
        body = JSON.parse(message.content.toString('utf8')) as Body
      } catch {
        logger.error('rabbitmq: a message that is not JSON was rejected')
        ch.nack(raw, false, false)
        return
      }
      const consumer = state.consumers.get(body.job)
      if (!consumer) {
        ch.nack(raw, false, true)
        return
      }
      try {
        await consumer.handler(body.payload, { attempt: body.attempt })
        ch.ack(raw)
      } catch (error) {
        const retry = body.retry ?? consumer.retry
        const attempts = retry?.attempts ?? 1
        if (retry && body.attempt < attempts) {
          try {
            await route({
              ...body,
              attempt: body.attempt + 1,
              due: Date.now() + retryDelayMs(retry, body.attempt),
              retry,
            })
            ch.ack(raw)
            return
          } catch (sendError) {
            logger.error('rabbitmq: a retry could not be sent; the job returns to its queue', {
              err: sendError,
            })
            ch.nack(raw, false, true)
            return
          }
        }
        logger.error('rabbitmq: a job failed for good', { job: body.job, err: error })
        ch.nack(raw, false, false) // a dead-letter exchange on the queue receives it
      }
    }

    /** Declares the ladder and the router, then starts every consumer. Runs after each (re)connect. */
    const setupConnection = async (model: ChannelModel) => {
      state.model = model
      state.asserted.clear()
      state.publish = await model.createConfirmChannel()
      state.consume = await model.createChannel()
      await state.consume.prefetch(options.concurrency)
      for (const ms of TIERS) {
        await state.publish.assertQueue(tierQueue(ms), {
          durable: true,
          arguments: {
            'x-message-ttl': ms,
            'x-dead-letter-exchange': '',
            'x-dead-letter-routing-key': dueQueue,
          },
        })
      }
      await state.publish.assertQueue(dueQueue, { durable: true })
      state.tags = []
      const consume = state.consume
      const router = await consume.consume(dueQueue, (message) => {
        if (!message) return
        const work = (async () => {
          try {
            await route(JSON.parse(message.content.toString('utf8')) as Body)
            consume.ack(message)
          } catch (error) {
            logger.error('rabbitmq: the delay router could not forward a message', { err: error })
            consume.nack(message, false, true)
          }
        })()
        state.inflight.add(work)
        work.finally(() => state.inflight.delete(work))
      })
      state.tags.push(router.consumerTag)
      for (const job of state.consumers.keys()) await startConsumer(job)
      state.connected = true
    }

    const startConsumer = async (job: string) => {
      const consume = state.consume
      if (!consume) return
      await assertWork(job)
      const started = await consume.consume(workQueue(job), (message) => {
        if (!message) return
        const work = run(message, consume, message as never)
        state.inflight.add(work)
        work.finally(() => state.inflight.delete(work))
      })
      state.tags.push(started.consumerTag)
    }

    const ensure = () => {
      state.ready ??= (async () => {
        const model = await connect(url, {
          recovery: {
            // a wrong address fails the start; once connected, a lost connection is retried for good
            initialMaxRetries: 4,
            setup: async (m: ChannelModel) => {
              state.connected = false
              await setupConnection(m)
            },
          },
        })
        model.on('disconnect', (error: Error) => {
          state.connected = false
          if (!state.stopping)
            logger.warn('rabbitmq: connection lost, reconnecting', { err: error })
        })
        model.on('error', (error: Error) =>
          logger.error('rabbitmq connection error', { err: error }),
        )
        state.close = () => model.close()
      })()
      return state.ready
    }

    state.start = ensure
    provide(Queue, {
      async add(job, payload, { at, delay, retry } = {}) {
        await ensure()
        const wait = at ? Math.max(0, at.getTime() - Date.now()) : delay ? delay * 1000 : 0
        await route({
          job,
          payload,
          attempt: 1,
          ...(wait > 0 && { due: Date.now() + wait }),
          ...(retry && { retry }),
        })
      },
      async process(job, handler, { retry } = {}) {
        await ensure()
        state.consumers.set(job, { handler, retry })
        await startConsumer(job)
      },
      // read by /metrics on every scrape (ADR-132): the messages ready in the job's work queue.
      // Delayed jobs wait in shared delay queues, so they are not counted per job.
      async depth(job) {
        await ensure()
        await assertWork(job)
        const found = await state.publish?.checkQueue(workQueue(job))
        return { waiting: found?.messageCount ?? 0 }
      },
      async cancel() {
        throw new Error(
          'queue.cancel() is not supported by @temenosjs/rabbitmq: RabbitMQ cannot take a waiting message back by key. Use @temenosjs/bullmq or @temenosjs/pg-boss, or make the job check its own state when it runs.',
        )
      },
    })
  },
  onStart: async ({ app }) => {
    // connect now so a wrong URL fails the start, not the first job
    await states.get(app)?.start?.()
  },
  health: ({ app }) => states.get(app)?.connected === true,
  onStop: async ({ app }) => {
    const state = states.get(app)
    if (!state) return
    state.stopping = true
    for (const tag of state.tags) await state.consume?.cancel(tag).catch(() => {})
    await Promise.allSettled([...state.inflight])
    await state.close?.().catch(() => {})
  },
})
