import * as Sentry from '@sentry/bun'
import { definePlugin, ErrorTracker, t } from 'temenos'

/** Options of `sentry()`. */
export interface SentryOptions {
  /** Where events go. Default: the `SENTRY_DSN` variable. With none, nothing is sent. */
  dsn?: string
  /** Default: `NODE_ENV`. */
  environment?: string
  /** Your release or commit, so errors group by version. Default: the `SENTRY_RELEASE` variable. */
  release?: string
  /** Share of errors sent, from 0 to 1. Default 1. */
  sampleRate?: number
}

/**
 * Sends unexpected errors to Sentry: every 500, a failed job, and a failed event listener, with the
 * request id as a tag and the user id as the Sentry user. Temenos JS adds nothing else about the user
 * or the request, and keeps no breadcrumbs (console output and outgoing calls of other requests).
 * Tracing is not turned on (no `tracesSampleRate`), and outgoing calls get no `sentry-trace` or
 * `baggage` header. The SDK itself adds to each report: the stack with a few source lines around
 * each frame, the host name, the runtime and operating system, and the list of installed packages.
 *
 * Add it first, so errors from plugins that start later are seen. If the process already called
 * `Sentry.init` itself, that setup is kept and the plugin only reports through it.
 *
 * @example
 * // src/app.ts
 * import { sentry } from '@temenosjs/sentry'
 *
 * export const app = createApp().use(sentry({ release: env.GIT_SHA })).use(loanModule) // SENTRY_DSN
 */
export const sentry = definePlugin({
  name: 'sentry',
  temenos: '^1',
  provides: ErrorTracker,
  options: t.Object({
    dsn: t.Optional(t.String({ minLength: 1 })),
    environment: t.Optional(t.String({ minLength: 1 })),
    release: t.Optional(t.String({ minLength: 1 })),
    sampleRate: t.Number({ default: 1, minimum: 0, maximum: 1 }),
  }),
  env: {
    SENTRY_DSN: t.Optional(t.String({ minLength: 1, secret: true })),
    SENTRY_RELEASE: t.Optional(t.String({ minLength: 1 })),
  },
  setup: ({ provide, options, env, logger }) => {
    const dsn = options.dsn ?? env.SENTRY_DSN
    const release = options.release ?? env.SENTRY_RELEASE
    if (!Sentry.getClient()) {
      if (!dsn && process.env.NODE_ENV === 'production') {
        logger.warn('sentry: no DSN (set SENTRY_DSN or pass sentry({ dsn })): errors are not sent')
      }
      Sentry.init({
        ...(dsn && { dsn }),
        environment: options.environment ?? process.env.NODE_ENV ?? 'development',
        ...(release && { release }),
        sampleRate: options.sampleRate,
        // The SDK's breadcrumbs (console output, outgoing calls) are kept per process, not per
        // request: the report of one member's error would carry what other requests logged and
        // called. None are kept.
        maxBreadcrumbs: 0,
        // No trace is sent, so no outgoing call carries `sentry-trace` or `baggage`: those would
        // go to every host the app calls, other companies' included.
        tracePropagationTargets: [],
      })
    }
    provide(ErrorTracker, {
      capture(error, context = {}) {
        const { requestId, userId, status, job, event, ...rest } = context
        Sentry.withScope((scope) => {
          if (requestId !== undefined) scope.setTag('request_id', String(requestId))
          if (status !== undefined) scope.setTag('status', String(status))
          if (job !== undefined) scope.setTag('job', String(job))
          if (event !== undefined) scope.setTag('event', String(event))
          if (userId !== undefined && userId !== null) scope.setUser({ id: String(userId) })
          if (Object.keys(rest).length > 0) scope.setExtras(rest)
          Sentry.captureException(error)
        })
      },
    })
  },
  onStop: async () => {
    // events are sent in the background: wait for them before the process ends
    await Sentry.flush(2000)
  },
})
