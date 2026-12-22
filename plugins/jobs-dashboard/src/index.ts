import {
  type BackgroundJob,
  type BackgroundList,
  background,
  currentUser,
  definePlugin,
  ForbiddenException,
  logger,
  NotFoundException,
  routes,
  t,
  UnauthorizedException,
} from 'temenos'
import {
  basicPassword,
  fromOwnPage,
  type JobsDashboardAllow,
  LOCAL_PASSWORD,
  MIN_PASSWORD,
  samePassword,
} from './access'
import { asset, page } from './page'

export type { JobsDashboardAllow, JobsDashboardRequest } from './access'

/** Options of `jobsDashboard()`. Say who may open it with `allow` or `password`: exactly one. */
export type JobsDashboardOptions = {
  /** Where the page is served. Default `'/admin/jobs'`. */
  prefix?: string
  /**
   * Show the payload of jobs and messages. Default `true`: sensitive fields are redacted as in the
   * logs, and the content of queued mail and SMS is never shown. `false` leaves payloads out.
   */
  payloads?: boolean
} & (
  | {
      /**
       * Who may use the dashboard, asked on every request. Only `true` lets it in; a function that
       * throws does not. The page shows the work of **every tenant and user**, so allow your own
       * operators, never a customer's admin.
       */
      allow: JobsDashboardAllow
      password?: undefined
    }
  | {
      /**
       * A shared password of at least 16 characters, from a secret environment variable. The browser
       * asks for it (HTTP Basic; any user name). For apps whose users do not log in with a cookie.
       */
      password: string
      allow?: undefined
    }
)

/** Jobs on one page of a list, unless the page asks for another number. */
const PAGE = 50
/** Jobs a search looks through at most: the queue has no index of what is in them. */
const SEARCHED = 1000
/** Jobs or messages one request may change. */
const MOST = 200

function check(options: JobsDashboardOptions): void {
  const { allow, password } = options ?? {}
  if ((allow === undefined) === (password === undefined)) {
    throw new Error(
      "jobsDashboard(): say who may open it with exactly one of allow or password, such as jobsDashboard({ allow: ({ user }) => user?.role === 'admin' }) or jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD }).",
    )
  }
  if (allow !== undefined && typeof allow !== 'function') {
    throw new Error('jobsDashboard({ allow }): give a function that answers true or false.')
  }
  if (password === undefined) return
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new Error(
      `jobsDashboard({ password }): use at least ${MIN_PASSWORD} characters, for example from 'openssl rand -base64 24'.`,
    )
  }
  if (password === LOCAL_PASSWORD && process.env.NODE_ENV === 'production') {
    throw new Error(
      'jobsDashboard({ password }): this is the example password from .env.example. Set JOBS_DASHBOARD_PASSWORD to one of your own in production.',
    )
  }
}

/** The first `enough` jobs that match; `partial` when it stopped before the end of the list. */
async function find(
  list: BackgroundList,
  enough: number,
  matches: (job: BackgroundJob) => boolean,
): Promise<{ found: BackgroundJob[]; partial: boolean }> {
  const found: BackgroundJob[] = []
  for (let offset = 0; offset < SEARCHED; offset += MOST) {
    const jobs = await background.list({ ...list, offset, limit: MOST })
    found.push(...jobs.filter(matches))
    if (jobs.length < MOST || found.length >= enough) return { found, partial: false }
  }
  return { found, partial: true }
}

const NO_STORE = { 'cache-control': 'no-store' }

const items = <const Item extends ReturnType<typeof t.Object>>(item: Item) =>
  t.Array(item, { minItems: 1, maxItems: MOST })
const jobRef = t.Object({
  job: t.String({ minLength: 1, maxLength: 200 }),
  id: t.String({ minLength: 1, maxLength: 500 }),
})
const messageRef = t.Object({
  source: t.Union([t.Literal('broker'), t.Literal('outbox')]),
  id: t.String({ minLength: 1, maxLength: 500 }),
})

/** Changes each item in turn; one that is gone or moved on is counted, not an error. */
async function each<Item>(list: readonly Item[], change: (item: Item) => Promise<boolean>) {
  let changed = 0
  for (const item of list) if (await change(item)) changed++
  return { changed, missed: list.length - changed }
}

/**
 * A page that shows the app's background work: every job with its counts, the jobs that wait, run
 * or failed, the crons with their next and last run, and the messages that failed for good. From
 * it you can run a failed or delayed job now, cancel a waiting one, run a cron, and send a failed
 * message again.
 *
 * Works with `@temenosjs/pg-boss`, `@temenosjs/bullmq` and jobs run from memory. SQS and RabbitMQ
 * cannot list their messages, so there it shows counts and crons only.
 *
 * Closed unless you say who may open it, with `allow` or `password`.
 *
 * @example
 * // src/app.ts
 * import { jobsDashboard } from '@temenosjs/jobs-dashboard'
 *
 * export const app = createApp()
 *   .use(pgBoss({ url: env.DATABASE_URL }))
 *   .use(jobsDashboard({ allow: ({ user }) => user?.role === 'admin' })) // open /admin/jobs
 *   .use(loanModule)
 */
export function jobsDashboard(options: JobsDashboardOptions) {
  check(options)
  const { allow, password } = options
  const prefix = options.prefix ?? '/admin/jobs'
  if (!/^(\/[\w.-]+)+$/.test(prefix)) {
    throw new Error(`jobsDashboard({ prefix: '${prefix}' }): use a path such as '/admin/jobs'.`)
  }

  type Context = { request: Request }

  const may = async (context: Context, action: 'view' | 'change'): Promise<boolean> => {
    if (password !== undefined) {
      const given = basicPassword(context.request.headers.get('authorization'))
      return given !== undefined && samePassword(given, password)
    }
    try {
      const asked = { request: context.request, user: currentUser(), action }
      return (await allow?.(asked)) === true
    } catch (error) {
      logger.error('jobs dashboard: allow() threw, so the request is refused', { err: error })
      return false
    }
  }

  /** Lets the request through, or throws the answer it gets. */
  const gate = async (context: Context, action: 'view' | 'change') => {
    if (!(await may(context, action))) {
      if (currentUser() && password === undefined)
        throw new ForbiddenException('You may not use the job dashboard')
      throw new UnauthorizedException(
        password === undefined ? 'Log in to use the job dashboard' : 'Password needed',
      )
    }
    if (action === 'change' && !fromOwnPage(context.request)) {
      throw new ForbiddenException('Changes are only taken from the dashboard page', {
        code: 'CSRF_REJECTED',
      })
    }
  }

  const withoutPayload = <Item extends { payload: unknown }>({
    payload: _payload,
    ...rest
  }: Item) => rest
  /** What a search looks at: only what the page would show, so a redacted value is never found. */
  const textOf = (job: BackgroundJob) =>
    [
      job.job,
      job.id,
      job.key,
      job.tenantId,
      job.error,
      options.payloads === false ? undefined : JSON.stringify(job.payload),
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase()
  const detailOf = (job: BackgroundJob) =>
    options.payloads === false ? { ...withoutPayload(job), hidden: true } : job

  const hide = { detail: { hide: true } } as const

  return definePlugin({
    name: 'jobs-dashboard',
    temenos: '^1',
    routes: () =>
      // `public` only turns off the app's own login check: `gate` guards every route here
      routes(prefix, { public: true })
        .onBeforeHandle(({ set }) => {
          Object.assign(set.headers, NO_STORE)
        })
        .get(
          '/',
          async (context) => {
            if (password !== undefined && !(await may(context, 'view'))) {
              return new Response('Password needed', {
                status: 401,
                headers: {
                  ...NO_STORE,
                  'www-authenticate': 'Basic realm="jobs dashboard", charset="UTF-8"',
                },
              })
            }
            await gate(context, 'view')
            return page(prefix)
          },
          hide,
        )
        .get(
          '/assets/:name',
          async (context) => {
            await gate(context, 'view')
            return asset(context.params.name, context.request.headers.get('accept-encoding'))
          },
          { ...hide, params: t.Object({ name: t.String({ maxLength: 40 }) }) },
        )
        .get(
          '/api/overview',
          async (context) => {
            await gate(context, 'view')
            const [jobs, messages, canChange] = await Promise.all([
              background.jobs(),
              background.messages({ limit: 1 }),
              may(context, 'change'),
            ])
            return { jobs, failedMessages: messages.total, canChange }
          },
          hide,
        )
        .get(
          '/api/history',
          async (context) => {
            await gate(context, 'view')
            const names = (await background.jobs()).map((summary) => summary.name)
            const days = await Promise.all(names.map((job) => background.history({ job })))
            const start = days[0]?.[0]?.at.getTime()
            // the queue cannot tell
            if (start === undefined) return { jobs: null }
            return {
              start,
              points: days[0]?.length,
              jobs: Object.fromEntries(
                names.map((name, i) => [
                  name,
                  {
                    done: days[i]?.map((point) => point.done),
                    failed: days[i]?.map((point) => point.failed),
                  },
                ]),
              ),
            }
          },
          hide,
        )
        .get(
          '/api/jobs',
          async (context) => {
            await gate(context, 'view')
            const { state, job, offset, limit, search } = context.query
            const list = { state, ...(job && { job }) }
            const text = search?.trim().toLowerCase()
            const { found, partial } = text
              ? await find(list, offset + limit + 1, (one) => textOf(one).includes(text))
              : {
                  found: await background.list({ ...list, offset, limit: limit + 1 }),
                  partial: false,
                }
            const rest = text ? found.slice(offset) : found
            return {
              jobs: rest.slice(0, limit).map(withoutPayload),
              more: rest.length > limit,
              ...(partial && { searched: SEARCHED }),
            }
          },
          {
            ...hide,
            query: t.Object({
              state: t.Union([
                t.Literal('waiting'),
                t.Literal('delayed'),
                t.Literal('active'),
                t.Literal('failed'),
                t.Literal('done'),
              ]),
              job: t.Optional(t.String({ maxLength: 200 })),
              offset: t.Integer({ default: 0, minimum: 0, maximum: 10_000 }),
              limit: t.Integer({ default: PAGE, minimum: 1, maximum: 100 }),
              search: t.Optional(t.String({ maxLength: 200 })),
            }),
          },
        )
        .get(
          '/api/job',
          async (context) => {
            await gate(context, 'view')
            const found = await background.get(context.query.job, context.query.id)
            if (!found) throw new NotFoundException('This job is no longer in the queue')
            return detailOf(found)
          },
          { ...hide, query: jobRef },
        )
        .post(
          '/api/jobs',
          async (context) => {
            await gate(context, 'change')
            const { action, items: list } = context.body
            return each(list, ({ job, id }) => background[action](job, id))
          },
          {
            ...hide,
            body: t.Object({
              action: t.Union([t.Literal('retry'), t.Literal('remove')]),
              items: items(jobRef),
            }),
          },
        )
        .post(
          '/api/cron',
          async (context) => {
            await gate(context, 'change')
            if (!(await background.runCron(context.body.name)))
              throw new NotFoundException('No cron has this name')
            return { changed: 1, missed: 0 }
          },
          { ...hide, body: t.Object({ name: t.String({ minLength: 1, maxLength: 200 }) }) },
        )
        .get(
          '/api/messages',
          async (context) => {
            await gate(context, 'view')
            const { messages, total } = await background.messages({ limit: MOST })
            return {
              total,
              messages:
                options.payloads === false
                  ? messages.map((message) => ({ ...withoutPayload(message), hidden: true }))
                  : messages,
            }
          },
          hide,
        )
        .post(
          '/api/messages',
          async (context) => {
            await gate(context, 'change')
            const { action, items: list } = context.body
            return each(list, (message) =>
              action === 'retry'
                ? background.retryMessage(message)
                : background.discardMessage(message),
            )
          },
          {
            ...hide,
            body: t.Object({
              action: t.Union([t.Literal('retry'), t.Literal('discard')]),
              items: items(messageRef),
            }),
          },
        ),
  })()
}
