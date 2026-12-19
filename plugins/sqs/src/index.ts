import {
  CreateQueueCommand,
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  ListQueuesCommand,
  type Message,
  QueueDoesNotExist,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs'
import { definePlugin, type JobRetry, type JobRun, Queue, t } from 'temenos'
import { queueName, retryDelayMs } from './retry'

/** SQS delays a message by 900 seconds at most; a longer wait is sent again each time it comes due. */
const MAX_DELAY_S = 900
/** A message due in less than this runs now. */
const IMMEDIATE_MS = 1000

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
  client: SQSClient
  urls: Map<string, Promise<string>>
  handlers: Map<
    string,
    { handler: (payload: unknown, run?: JobRun) => unknown; retry?: JobRetry | undefined }
  >
  pollers: Promise<void>[]
  inflight: Set<Promise<unknown>>
  stop: AbortController
}

const states = new WeakMap<object, State>()

/**
 * Runs `job()`s on Amazon SQS: durable, retried, delayed, and shared by every instance. The AWS region
 * and credentials come from the usual places (environment, shared config, an IAM role of the task or
 * pod). Add it before the modules that define jobs.
 *
 * - **One queue per job**, named `<prefix><job>`; they are created when first used (`create: false` to
 *   require queues you made yourself, which also means the app needs no `sqs:CreateQueue` permission).
 * - **At least once.** A handler that runs longer than `visibilityTimeout` is run again by SQS, so
 *   keep jobs safe to repeat (the same is true of every queue plugin).
 * - **Delay.** SQS delays up to 15 minutes by itself; a longer `delay` or `at` is sent again each time
 *   it comes due, so it can wait for days.
 * - **Retries.** A failed job is sent again after its backoff. When its attempts are used up it is
 *   dropped and logged: set a dead-letter queue with `maxReceiveCount` on the queue to keep it.
 * - **No `cancel` and no cron.** SQS cannot find a message by key, so `queue.cancel` throws, and it has
 *   no scheduler, so `cron()` runs on a timer behind the database lock.
 *
 * @example
 * // src/app.ts
 * import { sqs } from '@temenosjs/sqs'
 *
 * export const app = createApp().use(sqs({ region: 'ap-south-1' })).use(loanModule)
 */
export const sqs = definePlugin({
  name: 'sqs',
  temenos: '^1',
  provides: Queue,
  options: t.Object({
    region: t.Optional(t.String({ minLength: 1 })),
    /** Replaces the AWS address (an emulator such as ElasticMQ or LocalStack). */
    endpoint: t.Optional(t.String({ minLength: 1 })),
    /** Put before every queue name, to share one AWS account between apps. Default `'temenos-'`. */
    prefix: t.String({ default: 'temenos-' }),
    /** Create a job's queue when it is first used. Default true. */
    create: t.Boolean({ default: true }),
    /** Jobs one instance runs at the same time, per job name. Default 5. */
    concurrency: t.Number({ default: 5, minimum: 1 }),
    /** Seconds a received message stays hidden while its handler runs. Default 300. */
    visibilityTimeout: t.Number({ default: 300, minimum: 1, maximum: 43_200 }),
    /** Seconds a receive waits for a message (long polling, at most 20). Default 20. */
    waitSeconds: t.Number({ default: 20, minimum: 0, maximum: 20 }),
  }),
  setup: ({ provide, options, logger, app }) => {
    const region = options.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION
    if (!region && !options.endpoint) {
      throw new Error(
        'sqs(): no AWS region. Pass sqs({ region }) or set the AWS_REGION environment variable.',
      )
    }
    const state: State = {
      client: new SQSClient({
        region: region ?? 'us-east-1',
        ...(options.endpoint && { endpoint: options.endpoint }),
      }),
      urls: new Map(),
      handlers: new Map(),
      pollers: [],
      inflight: new Set(),
      stop: new AbortController(),
    }
    states.set(app, state)

    /** The queue's URL, found or created once. */
    const urlOf = (job: string): Promise<string> => {
      let url = state.urls.get(job)
      if (!url) {
        const name = queueName(options.prefix, job)
        url = (async () => {
          try {
            return (await state.client.send(new GetQueueUrlCommand({ QueueName: name })))
              .QueueUrl as string
          } catch (error) {
            if (!(error instanceof QueueDoesNotExist) || !options.create) {
              throw error instanceof QueueDoesNotExist
                ? new Error(
                    `sqs: the queue '${name}' does not exist. Create it, or leave create on so the plugin does.`,
                  )
                : error
            }
            return (await state.client.send(new CreateQueueCommand({ QueueName: name })))
              .QueueUrl as string
          }
        })()
        url.catch(() => state.urls.delete(job))
        state.urls.set(job, url)
      }
      return url
    }

    /** Sends a message to its queue, delayed as far as SQS can and the rest left to its `due`. */
    const route = async (body: Body) => {
      const wait = Math.max(0, (body.due ?? 0) - Date.now())
      const delay = wait <= IMMEDIATE_MS ? 0 : Math.min(MAX_DELAY_S, Math.ceil(wait / 1000))
      await state.client.send(
        new SendMessageCommand({
          QueueUrl: await urlOf(body.job),
          MessageBody: JSON.stringify(body),
          ...(delay > 0 && { DelaySeconds: delay }),
        }),
      )
    }

    const remove = async (url: string, message: Message) => {
      await state.client.send(
        new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: message.ReceiptHandle as string }),
      )
    }

    /** Handles one received message: defer it if not due, run it, then delete it (or send the retry). */
    const handle = async (url: string, job: string, message: Message) => {
      const consumer = state.handlers.get(job)
      let body: Body
      try {
        body = JSON.parse(message.Body ?? '') as Body
      } catch {
        logger.error('sqs: a message that is not JSON was dropped', { job })
        await remove(url, message)
        return
      }
      try {
        if ((body.due ?? 0) - Date.now() > IMMEDIATE_MS) {
          await route(body) // not due yet: wait again
          await remove(url, message)
          return
        }
        try {
          await consumer?.handler(body.payload, { attempt: body.attempt })
        } catch (error) {
          const retry = body.retry ?? consumer?.retry
          if (retry && body.attempt < retry.attempts) {
            await route({
              ...body,
              attempt: body.attempt + 1,
              due: Date.now() + retryDelayMs(retry, body.attempt),
              retry,
            })
          } else {
            logger.error('sqs: a job failed for good and was dropped', { job, err: error })
          }
        }
        await remove(url, message)
      } catch (error) {
        // the message stays; SQS shows it again when its visibility timeout ends
        logger.error('sqs: a message could not be settled; it will be delivered again', {
          job,
          err: error,
        })
      }
    }

    /** Long-polls one job's queue until the app stops, running up to `concurrency` messages at once. */
    const poll = async (job: string) => {
      const url = await urlOf(job)
      let running = 0
      const free = () => new Promise<void>((resolve) => setTimeout(resolve, 20))
      while (!state.stop.signal.aborted) {
        if (running >= options.concurrency) {
          await free()
          continue
        }
        try {
          const received = await state.client.send(
            new ReceiveMessageCommand({
              QueueUrl: url,
              MaxNumberOfMessages: Math.min(10, options.concurrency - running),
              WaitTimeSeconds: options.waitSeconds,
              VisibilityTimeout: options.visibilityTimeout,
            }),
            { abortSignal: state.stop.signal },
          )
          for (const message of received.Messages ?? []) {
            running++
            const work = handle(url, job, message).finally(() => {
              running--
              state.inflight.delete(work)
            })
            state.inflight.add(work)
          }
        } catch (error) {
          if (state.stop.signal.aborted) return
          logger.error('sqs: receiving failed; trying again shortly', { job, err: error })
          await new Promise((resolve) => setTimeout(resolve, 2000))
        }
      }
    }

    provide(Queue, {
      async add(job, payload, { at, delay, retry } = {}) {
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
        state.handlers.set(job, { handler, retry })
        await urlOf(job) // creates the queue now, so a wrong name or missing permission fails the start
        state.pollers.push(poll(job))
      },
      // read by /metrics on every scrape (ADR-132); SQS's counts are approximate by design
      async depth(job) {
        const { Attributes: found = {} } = await state.client.send(
          new GetQueueAttributesCommand({
            QueueUrl: await urlOf(job),
            AttributeNames: [
              'ApproximateNumberOfMessages',
              'ApproximateNumberOfMessagesDelayed',
              'ApproximateNumberOfMessagesNotVisible',
            ],
          }),
        )
        const read = (name: string) => Number(found[name as keyof typeof found] ?? 0) || 0
        return {
          waiting: read('ApproximateNumberOfMessages'),
          delayed: read('ApproximateNumberOfMessagesDelayed'),
          active: read('ApproximateNumberOfMessagesNotVisible'),
        }
      },
      async cancel() {
        throw new Error(
          'queue.cancel() is not supported by @temenosjs/sqs: SQS cannot find a waiting message by key. Use @temenosjs/bullmq or @temenosjs/pg-boss, or make the job check its own state when it runs.',
        )
      },
    })
  },
  health: async ({ app }) => {
    const state = states.get(app)
    if (!state) return false
    await state.client.send(new ListQueuesCommand({ MaxResults: 1 }))
    return true
  },
  onStop: async ({ app }) => {
    const state = states.get(app)
    if (!state) return
    state.stop.abort()
    await Promise.allSettled([...state.pollers, ...state.inflight])
    state.client.destroy()
  },
})
