import { type AuthUser, runWithContext as runInContext } from '../context'
import { generateRequestId } from '../context/request-id'
import { startRequest } from '../elysia/start-request'
import { TemenosConfigError } from '../errors/config-error'
import { type Registry, registryFor } from '../plugins/registry'
import { runBound } from '../plugins/run-bound'
import { assertTenantId } from '../tenant/validate'

/** Who and what `runWithContext()` runs the code as. Everything is optional. */
export interface RunWithContextOptions {
  /** The logged-in user inside: `currentUser()` answers it. Default: nobody. */
  user?: AuthUser | null
  /** The tenant inside: `currentTenant()` answers it. Default: none. */
  tenantId?: string | null
  /** The id on its log lines and in `currentRequest().id`. Default: a new one. */
  requestId?: string
}

/** The generation of each app whose plugins `runWithContext` has started. */
const started = new WeakMap<Registry, number>()

/** Starts the app's plugins the way its first request would, once per start of the app. */
async function startPlugins(
  app: { handle(request: Request): Promise<Response> },
  registry: Registry,
) {
  if (started.get(registry) === registry.generation) return
  const start = async () => {
    // a context of its own: the request hook would otherwise take over the caller's
    await runInContext({ requestId: generateRequestId() }, () => app.handle(startRequest()))
    // a plugin that failed only turned that answer into a 500: its error is what the caller must see
    await registry.startQueue
  }
  if (registry.testTransaction) await registry.testTransaction.ready(start)
  else await start()
  started.set(registry, registry.generation)
}

/**
 * Runs `fn` as work of `app` outside a request: in a script, a test, or a cron you schedule yourself.
 * Inside it everything that needs a request or job works as it does in a job: `db` and
 * `transaction()`, `cache`, `mail`, `queue`, `emit`, the logger (with a request id), `currentUser()`,
 * `currentTenant()`, `withTenant()` and `currentRequest()`. The app's plugins start first if nothing
 * has started them yet; the app does not listen, and its crons and job workers do not start. When a
 * plugin cannot start, its error is thrown and `fn` does not run.
 *
 * Pass the app made by `createApp()`, or the object `testApp()` returned (then the test's fakes and
 * rollback transaction are used). Resolves with what `fn` returns.
 *
 * @example
 * import { runWithContext } from 'temenos'
 * import { app } from '../src/app'
 *
 * await runWithContext(app, { tenantId: 'acme' }, async () => {
 *   await loanService.closeOverdue()
 * })
 */
export function runWithContext<T>(app: object, fn: () => T | Promise<T>): Promise<T>
/** Runs `fn` as work of `app`, as the given user, tenant or request id (see the other signature). */
export function runWithContext<T>(
  app: object,
  options: RunWithContextOptions,
  fn: () => T | Promise<T>,
): Promise<T>
export async function runWithContext<T>(
  app: object,
  optionsOrFn: RunWithContextOptions | (() => T | Promise<T>),
  maybeFn?: () => T | Promise<T>,
): Promise<T> {
  const registry = app && typeof app === 'object' ? registryFor(app) : undefined
  if (!registry) {
    throw new TemenosConfigError(
      'runWithContext(app, fn) needs the app made by createApp() (or a testApp()) as its first argument, so it knows which database, cache and plugins to use.',
    )
  }
  const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn
  if (typeof fn !== 'function') {
    throw new TemenosConfigError('runWithContext(app, options, fn): fn must be a function.')
  }
  const options = typeof optionsOrFn === 'function' ? {} : (optionsOrFn ?? {})
  const tenantId = options.tenantId == null ? null : assertTenantId(options.tenantId)
  await startPlugins(
    registry.app as unknown as { handle(request: Request): Promise<Response> },
    registry,
  )
  return runBound(
    registry,
    { requestId: options.requestId ?? null, user: options.user ?? null, tenantId },
    async () => fn(),
  )
}
