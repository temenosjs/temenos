import { definePlugin, envFlags, Flags, t } from 'temenos'
import { type PostHogFlags, posthogFlags } from './provider'

/** Options of `posthog()`. */
export interface PostHogOptions {
  /** Your project token (`phc_...`). Default: the `POSTHOG_PROJECT_TOKEN` variable. */
  projectToken?: string
  /** Where the project lives. Default: the `POSTHOG_HOST` variable, else `https://us.i.posthog.com`. */
  host?: string
  /** The PostHog group type a tenant is, for flags rolled out by group. Default `'tenant'`. */
  tenantGroup?: string
  /** How old an answer may get, in seconds: the time a change in PostHog takes to arrive. Default 30.
   * With `POSTHOG_SECRET_KEY`, PostHog's own library waits at least 5 since its version 6.12. */
  refreshSeconds?: number
  /** Tell PostHog who got which value (`$feature_flag_called`), which experiments need. Default `true`. */
  sendEvents?: boolean
  /** How long the start waits for the flag definitions, in seconds. Default 5. */
  startTimeoutSeconds?: number
}

const booted = new WeakMap<object, PostHogFlags>()

/**
 * Answers `flags.enabled()` and `flags.value()` from PostHog feature flags.
 *
 * With `POSTHOG_SECRET_KEY` (a project secret key that may read flags) the definitions are loaded
 * at the start and refreshed every `refreshSeconds`, and flags are worked out in the process with
 * no request. Without it PostHog is asked once per person every `refreshSeconds`. When PostHog
 * cannot be reached the last known answer is used, else the flag's declared default.
 *
 * With no project token (a laptop, tests) flags are read from `FLAG_<NAME>` variables, as without
 * the plugin.
 *
 * @example
 * // src/app.ts
 * import { posthog } from '@temenosjs/posthog'
 *
 * export const app = createApp().use(posthog()).use(loanModule) // POSTHOG_PROJECT_TOKEN
 */
export const posthog = definePlugin({
  name: 'posthog',
  temenos: '^1',
  provides: Flags,
  options: t.Object({
    projectToken: t.Optional(t.String({ minLength: 1 })),
    host: t.Optional(t.String({ pattern: '^https?://' })),
    tenantGroup: t.String({ default: 'tenant', minLength: 1 }),
    refreshSeconds: t.Number({ default: 30, minimum: 1 }),
    sendEvents: t.Boolean({ default: true }),
    startTimeoutSeconds: t.Number({ default: 5, minimum: 0 }),
  }),
  env: {
    POSTHOG_PROJECT_TOKEN: t.Optional(t.String()),
    POSTHOG_SECRET_KEY: t.Optional(t.String({ secret: true })),
    POSTHOG_HOST: t.Optional(t.String()),
  },
  setup: ({ provide, options, env, logger, app }) => {
    const projectToken = options.projectToken ?? env.POSTHOG_PROJECT_TOKEN
    if (!projectToken) {
      if (process.env.NODE_ENV === 'production') {
        logger.warn(
          'posthog: no project token (set POSTHOG_PROJECT_TOKEN): flags are read from FLAG_<NAME> variables',
        )
      }
      booted.delete(app)
      provide(Flags, envFlags())
      return
    }
    const provider = posthogFlags({
      projectToken,
      host: options.host ?? (env.POSTHOG_HOST || 'https://us.i.posthog.com'),
      ...(env.POSTHOG_SECRET_KEY && { secretKey: env.POSTHOG_SECRET_KEY }),
      tenantGroup: options.tenantGroup,
      refreshMs: options.refreshSeconds * 1000,
      sendEvents: options.sendEvents,
    })
    booted.set(app, provider)
    provide(Flags, provider)
  },
  onStart: async ({ app, options, logger }) => {
    if ((await booted.get(app)?.start(options.startTimeoutSeconds * 1000)) === false) {
      logger.warn(
        'posthog: the flag definitions did not load (check POSTHOG_SECRET_KEY and POSTHOG_HOST): until they do, PostHog is asked per person',
      )
    }
  },
  onStop: async ({ app }) => {
    // events are sent in the background: wait for them before the process ends
    await booted.get(app)?.stop()
  },
})
