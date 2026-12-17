import type { AnyElysia } from 'elysia'
import { stopEvents } from '../events/engine'
import { stopCrons } from '../jobs/cron'
import { stopJobs } from '../jobs/engine'
import { sanitizeError } from '../logger/redact'
import { ErrorTracker } from '../plugins/contracts'
import { getProvider, type Registry, stopPlugins } from '../plugins/registry'
import { closeStreams } from '../realtime'
import { closeSockets } from './ws'

/** Longest a shutdown may take before in-flight requests are cut and the process stops anyway. */
export const SHUTDOWN_TIMEOUT_MS = 30_000

const timedOut = Symbol('timed out')

async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof timedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<typeof timedOut>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), Math.max(0, ms))
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Stops the app gracefully: refuse new connections, let in-flight requests finish, stop plugins in
 * reverse start order, then run the app's own `onStop` hooks. Returns `true` when everything ended
 * within the time limit. Calling it again returns the same shutdown.
 */
export function shutdown(
  app: AnyElysia,
  registry: Registry,
  timeoutMs: number = SHUTDOWN_TIMEOUT_MS,
): Promise<boolean> {
  if (registry.shutdown) return registry.shutdown
  registry.stopping = true
  registry.shutdown = (async () => {
    const started = Date.now()
    let clean = true
    registry.logger.info('shutting down')
    // open event streams would otherwise hold the server's stop for the whole time limit
    closeStreams(registry)
    closeSockets(registry)
    const server = app.server
    if (server) {
      // Bun's stop() refuses new connections and resolves once in-flight requests are done
      if ((await within(Promise.resolve(server.stop()), timeoutMs)) === timedOut) {
        clean = false
        registry.logger.warn('in-flight requests did not finish in time; closing them', {
          timeoutMs,
        })
        await server.stop(true)
      }
    }
    // deliveries in flight finish before the database plugin goes away
    await within(stopEvents(registry), timeoutMs - (Date.now() - started))
    await within(stopCrons(registry), timeoutMs - (Date.now() - started))
    await within(stopJobs(registry), timeoutMs - (Date.now() - started))
    const left = timeoutMs - (Date.now() - started)
    if ((await within(stopPlugins(registry), left)) === timedOut) {
      clean = false
      registry.logger.warn('plugins did not stop in time', { timeoutMs })
    }
    try {
      // the app's own onStop hooks (the plugins are already stopped). `stop()` needs a running
      // server, so an app served through `handle` runs its hooks directly.
      if (server) await app.stop()
      else for (const hook of app.event.stop ?? []) await hook.fn(app)
    } catch (error) {
      clean = false
      registry.logger.error('onStop hook failed', { err: error })
    }
    registry.logger.info('shutdown complete', { clean, durationMs: Date.now() - started })
    reopen(registry)
    return clean
  })()
  return registry.shutdown
}

/**
 * Leaves a stopped app ready to start again: its next request or `listen()` starts the plugins,
 * crons, jobs, broker subscriptions and sagas anew (`resume`). A test file that stopped a `testApp()` can then serve
 * the same app over a real port.
 */
function reopen(registry: Registry): void {
  registry.stopping = false
  registry.shutdown = undefined
  registry.startQueue = Promise.resolve()
  registry.generation++
  registry.reopening = true
}

/** Longest a shutdown after an uncaught exception may take: the process state is no longer trusted. */
const CRASH_SHUTDOWN_MS = 5_000

/** Logs an error nobody caught and hands it to the error tracker (which never throws here). */
function reportEscaped(registry: Registry, message: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error))
  registry.logger.error(message, { err })
  try {
    getProvider(registry, ErrorTracker)?.capture(sanitizeError(err), { source: message })
  } catch (trackerError) {
    registry.logger.error('error tracker failed', { err: trackerError })
  }
}

/**
 * A plugin that cannot start when the server starts listening (a missing setting, a database that
 * refuses the connection) leaves an app that would answer 500 to every request, `/health`
 * included. Startup fails instead, the way a bad environment does: the error is logged and sent
 * to the error tracker, the app shuts down briefly and the process exits with code 1.
 */
export function failedToStart(
  app: AnyElysia,
  registry: Registry,
  plugin: string,
  error: unknown,
): Promise<never> {
  reportEscaped(registry, `plugin '${plugin}' failed to start; stopping the app`, error)
  return shutdown(app, registry, CRASH_SHUTDOWN_MS).then(() => process.exit(1))
}

/**
 * Shuts down on SIGTERM or SIGINT (a second signal exits at once). Installed when the server starts
 * listening, removed when the app stops, so apps served through `handle` never touch process signals.
 *
 * It also catches what no code caught. A rejected promise nobody awaited is logged and sent to the
 * error tracker, and the app keeps running. An uncaught exception is logged and sent too, then the
 * app shuts down (briefly) and the process exits with code 1: after one, nothing can be trusted, so
 * the process manager should start a fresh one.
 */
export function installSignalHandlers(app: AnyElysia, registry: Registry): void {
  if (registry.removeSignals) return
  const onSignal = (signal: string) => {
    if (registry.stopping) {
      registry.logger.warn('second signal; exiting now', { signal })
      process.exit(1)
    }
    registry.logger.info('signal received', { signal })
    void shutdown(app, registry).then((clean) => process.exit(clean ? 0 : 1))
  }
  const onRejection = (reason: unknown) => reportEscaped(registry, 'unhandled rejection', reason)
  const onException = (error: unknown) => {
    reportEscaped(registry, 'uncaught exception', error)
    if (registry.stopping) process.exit(1)
    void shutdown(app, registry, CRASH_SHUTDOWN_MS).then(() => process.exit(1))
  }
  process.on('unhandledRejection', onRejection)
  process.on('uncaughtException', onException)
  const signals = ['SIGTERM', 'SIGINT'] as const
  const handlers = signals.map((signal) => {
    const handler = () => onSignal(signal)
    process.on(signal, handler)
    return [signal, handler] as const
  })
  registry.removeSignals = () => {
    process.off('unhandledRejection', onRejection)
    process.off('uncaughtException', onException)
    for (const [signal, handler] of handlers) process.off(signal, handler)
    registry.removeSignals = undefined
  }
}
