import { Elysia } from 'elysia'
import { getContext } from '../context'
import { resolveUser } from '../elysia/auth'
import { awaitHandlers, lastResort } from '../elysia/await-handlers'
import { bodyLimits } from '../elysia/body-limit'
import { clientAddressOf } from '../elysia/client-address'
import { requestContext } from '../elysia/context'
import { errorHandler } from '../elysia/errors'
import { idempotency } from '../elysia/idempotency'
import { requestLogging } from '../elysia/logging'
import { apiReference } from '../elysia/openapi'
import { operations } from '../elysia/operations'
import { rateLimiting } from '../elysia/rate-limit'
import { consistentTarget } from '../elysia/request-target'
import { responseDefaults } from '../elysia/response'
import { fastResponseEncode } from '../elysia/response-encode'
import { dropFillerDefaults } from '../elysia/schema-defaults'
import { securityDefaults } from '../elysia/security'
import { installSignalHandlers } from '../elysia/shutdown'
import { storageRoute } from '../elysia/storage-route'
import { resolveTenant } from '../elysia/tenant'
import { requestTimeout } from '../elysia/timeout'
import { requestTracing } from '../elysia/tracing'
import { validationDefaults } from '../elysia/validation'
import { socketLimits } from '../elysia/ws'
import { loadFrameworkSecretFiles } from '../env/secret-files'
import { resolveI18n } from '../i18n'
import { flaggedKeysOf } from '../logger/flagged'
import { createLogger, type LoggerSettings, registerLoggerSettings } from '../logger/logger'
import { isHiddenKey, redact } from '../logger/redact'
import { bindRegistry, createRegistry, resume, stopPlugins } from '../plugins/registry'
import { checkServiceSecret, checkServices } from '../services/registry'
import { type CreateAppOptions, resolveConfig, setAppConfig } from './config'
import { unwatchEventLoop, watchEventLoop } from './event-loop'

/**
 * Creates the application: an Elysia instance with Temenos JS's defaults already installed.
 * Mount modules and plugins with `.use()`, and export the type of the result for Eden clients.
 *
 * @example
 * import { createApp } from 'temenos'
 *
 * export const app = createApp({ timezone: 'Asia/Kolkata' })
 *   .get('/ping', () => 'pong')
 *
 * export type App = typeof app
 */
export function createApp(options: CreateAppOptions = {}) {
  // SERVICE_SECRET_FILE, DATABASE_URL_FILE, ...: the framework's own secrets from files (ADR-130)
  loadFrameworkSecretFiles()
  dropFillerDefaults()
  fastResponseEncode()
  const config = resolveConfig(options)
  // `standardHostname: false`: the router finds the path after the host wherever it ends, which is
  // right for plain HTTP. `consistentTarget` changes it for a listener with TLS, and refuses any
  // request whose path the router would read differently from everything else (ADR-197).
  const first = new Elysia({ handler: { standardHostname: false } }).use(requestContext)
  const base = clientAddressOf(
    consistentTarget(first, config).use(requestTimeout).use(responseDefaults),
    config.security.trustProxy,
  )
  // A test transaction (testApp({ database: 'rollback' })) must be joined before the user is
  // looked up: a session written by an earlier request of the test lives only inside it. Elysia
  // runs transform hooks and derives in the order they are added, so this goes first. All onRequest
  // hooks have run by then, so the database plugin has started and its provider is registered.
  // Only rollback mode sets testTransaction, so nothing is awaited in production.
  const made: { registry?: ReturnType<typeof createRegistry> } = {}
  base.onTransform({ as: 'global' }, () => {
    const open = made.registry?.testTransaction
    if (!open) return
    const context = getContext()
    if (context) return open.attachRequest(context)
  })
  const app = resolveUser(validationDefaults(awaitHandlers(base))).use(errorHandler)
  lastResort(app, config)
  if (options.tenant) resolveTenant(app, options.tenant)
  if (options.i18n) {
    const i18n = resolveI18n(options.i18n)
    app.onRequest(({ request }) => {
      const context = getContext()
      if (context) context.i18n = i18n.forRequest(request, () => context.user)
    })
  }
  const flagged = flaggedKeysOf(app)
  const loggerSettings: LoggerSettings = {
    level: config.logger.level,
    // a copy: setLogLevel changes it while the app runs
    levels: Object.assign(Object.create(null), config.logger.levels),
    format: config.logger.format,
    redact: config.logger.redact,
    flaggedKeys: flagged,
    sinks: [],
  }
  const logger = createLogger(loggerSettings)
  registerLoggerSettings(app, loggerSettings)
  const redactRules = () => ({ keys: flagged(), paths: config.logger.redact })
  const hides = (name: string) => isHiddenKey(name, redactRules())
  const { health, ready, metrics, heap } = config.ops
  const probes = new Set(
    [health, ready, metrics, heap].flatMap((route) => (route ? [route.path] : [])),
  )
  const registry = createRegistry(app, logger)
  made.registry = registry
  requestLogging(app, logger, hides, probes, config.logger.requests ?? null, registry)
  securityDefaults(app, config)
  bodyLimits(app, config)
  socketLimits(app, config)
  rateLimiting(app, config)
  idempotency(app)
  registry.redaction = { hides, apply: (value) => redact(value, redactRules()) }
  requestTracing(app, registry, hides)
  app
    .onRequest(() => {
      // a stopped app (testApp().stop()) starts again on its next request
      resume(registry)
      const context = getContext()
      if (context) bindRegistry(context, registry)
    })
    // every service() client must know where its service is before the app takes requests
    .onStart(() => resume(registry))
    // a service of a system must hold the system's secret before it reports ready
    .onStart(() => checkServiceSecret(config.service.name))
    .onStart(() => checkServices())
    .onStart(() => installSignalHandlers(app, registry))
    .onStart(() => watchEventLoop(registry))
    .onStop(() => {
      registry.removeSignals?.()
      unwatchEventLoop(registry)
      return stopPlugins(registry)
    })
  operations(app, config, registry)
  storageRoute(app, registry)
  apiReference(app, config.docs)
  setAppConfig(app, config)
  return app
}
