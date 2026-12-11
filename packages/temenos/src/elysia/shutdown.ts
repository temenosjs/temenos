import type { AnyElysia } from 'elysia'
import { stopEvents } from '../events/engine'
import { stopCrons } from '../jobs/cron'
import { stopJobs } from '../jobs/engine'
import { type Registry, stopPlugins } from '../plugins/registry'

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
    return clean
  })()
  return registry.shutdown
}

/**
 * Shuts down on SIGTERM or SIGINT (a second signal exits at once). Installed when the server starts
 * listening, removed when the app stops, so apps served through `handle` never touch process signals.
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
  const signals = ['SIGTERM', 'SIGINT'] as const
  const handlers = signals.map((signal) => {
    const handler = () => onSignal(signal)
    process.on(signal, handler)
    return [signal, handler] as const
  })
  registry.removeSignals = () => {
    for (const [signal, handler] of handlers) process.off(signal, handler)
    registry.removeSignals = undefined
  }
}
