import { init, type LDClient, type LDOptions } from '@launchdarkly/node-server-sdk'
import { definePlugin, envFlags, Flags, type FlagValue, t } from 'temenos'
import { contextOf } from './context'

/** Options of `launchdarkly()`. */
export interface LaunchDarklyOptions {
  /** The SDK key of the environment (`sdk-...`). Default: the `LAUNCHDARKLY_SDK_KEY` variable. */
  sdkKey?: string
  /** The LaunchDarkly instance your account is on. Default `'us'`. */
  region?: 'us' | 'eu' | 'federal'
  /** The address of your Relay Proxy, when the app must not reach LaunchDarkly itself. */
  relayUrl?: string
  /** The context kind a tenant is. Default `'tenant'`. */
  tenantKind?: string
  /** Send evaluation events, which experiments and flag insights need. Default `true`. */
  sendEvents?: boolean
  /** How long the start waits for the flags, in seconds. Default 5. */
  startTimeoutSeconds?: number
}

const DOMAINS = {
  us: undefined,
  eu: 'eu.launchdarkly.com',
  federal: 'launchdarkly.us',
} as const

function endpointsOf(region: keyof typeof DOMAINS, relayUrl: string | undefined): LDOptions {
  if (relayUrl) return { baseUri: relayUrl, streamUri: relayUrl, eventsUri: relayUrl }
  const domain = DOMAINS[region]
  if (!domain) return {}
  return {
    baseUri: `https://sdk.${domain}`,
    streamUri: `https://stream.${domain}`,
    eventsUri: `https://events.${domain}`,
  }
}

const booted = new WeakMap<object, { connect: () => LDClient; client?: LDClient }>()

/**
 * Answers `flags.enabled()` and `flags.value()` from LaunchDarkly, through its server SDK: the rules
 * are streamed to the app and worked out in the process, so a flag costs no request and a change
 * arrives within a second or so. When LaunchDarkly cannot be reached the last rules received are
 * used, else the flag's declared default.
 *
 * With no SDK key (a laptop, tests) flags are read from `FLAG_<NAME>` variables, as without the
 * plugin.
 *
 * @example
 * // src/app.ts
 * import { launchdarkly } from '@temenosjs/launchdarkly'
 *
 * export const app = createApp().use(launchdarkly()).use(loanModule) // LAUNCHDARKLY_SDK_KEY
 */
export const launchdarkly = definePlugin({
  name: 'launchdarkly',
  temenos: '^1',
  provides: Flags,
  options: t.Object({
    sdkKey: t.Optional(t.String({ minLength: 1 })),
    region: t.Union([t.Literal('us'), t.Literal('eu'), t.Literal('federal')], { default: 'us' }),
    relayUrl: t.Optional(t.String({ pattern: '^https?://' })),
    tenantKind: t.String({ default: 'tenant', pattern: '^(?!(kind|multi|user)$)[A-Za-z0-9._-]+$' }),
    sendEvents: t.Boolean({ default: true }),
    startTimeoutSeconds: t.Number({ default: 5, minimum: 0 }),
  }),
  env: { LAUNCHDARKLY_SDK_KEY: t.Optional(t.String({ secret: true })) },
  setup: ({ provide, options, env, logger, app }) => {
    const sdkKey = options.sdkKey ?? env.LAUNCHDARKLY_SDK_KEY
    if (!sdkKey) {
      if (process.env.NODE_ENV === 'production') {
        logger.warn(
          'launchdarkly: no SDK key (set LAUNCHDARKLY_SDK_KEY): flags are read from FLAG_<NAME> variables',
        )
      }
      booted.delete(app)
      provide(Flags, envFlags())
      return
    }
    const line = (level: 'debug' | 'info' | 'warn' | 'error') => (message?: unknown) =>
      logger[level](`launchdarkly: ${String(message)}`)
    const state: { connect: () => LDClient; client?: LDClient } = {
      connect: () =>
        init(sdkKey, {
          ...endpointsOf(options.region, options.relayUrl?.replace(/\/+$/, '')),
          sendEvents: options.sendEvents,
          // the SDK's own start-up lines are noise at info
          logger: {
            debug: line('debug'),
            info: line('debug'),
            warn: line('warn'),
            error: line('error'),
          },
        }),
    }
    booted.set(app, state)
    provide(Flags, {
      async evaluate(name, context, fallback): Promise<FlagValue | undefined> {
        if (!state.client) throw new Error('LaunchDarkly is not started')
        return state.client.variation(name, contextOf(context, options.tenantKind), fallback)
      },
    })
  },
  onStart: async ({ app, options, logger }) => {
    const state = booted.get(app)
    if (!state) return
    state.client = state.connect()
    try {
      await state.client.waitForInitialization({ timeout: options.startTimeoutSeconds })
    } catch (error) {
      logger.warn(
        `launchdarkly: the flags did not load (${error instanceof Error ? error.message : String(error)}): the declared defaults are used until they do`,
      )
    }
  },
  onStop: async ({ app }) => {
    const state = booted.get(app)
    const client = state?.client
    if (!state || !client) return
    delete state.client
    // close() drops the events still waiting
    await Promise.race([client.flush().catch(() => undefined), Bun.sleep(2_000)])
    client.close()
  },
})
