import { AsyncLocalStorage } from 'node:async_hooks'
import { enterContext, generateRequestId, type RequestContext } from '../context'
import { rawClient, TURN } from '../database/database'
import { queued } from '../database/transaction'
import { Database, type DatabaseProvider } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'

/** Thrown to roll the test transaction back; never leaves this module. */
const ROLLBACK = Symbol('temenos.rollback')

/**
 * On a database provider that has no transaction to keep open for a whole test (DynamoDB): why not, and
 * what to do instead. For the official plugins, not part of the public API.
 */
const NO_ROLLBACK_TESTS = Symbol.for('temenos.noRollbackTests')

/**
 * A request the test sent through `testApp()`: which test transaction it belongs to, and, once its
 * context joined that transaction, how to end the savepoint it runs in.
 */
interface RequestScope {
  owner: object
  end?: () => Promise<void>
}
const requestScope = new AsyncLocalStorage<RequestScope>()

/**
 * Opens one transaction on the app's database and keeps it open. Every request of the app joins
 * it, and so does the test body itself after `ready()`, so factories and seeds are undone too.
 * `close()` rolls it back, leaving the database exactly as the test found it.
 *
 * The transaction is opened through the `Database` contract, so any provider works.
 */
export function openRollback(registry: Registry): NonNullable<Registry['testTransaction']> {
  /**
   * Shared by the test body's context and every request's: filled when the transaction opens, so
   * code that ran before it joins the moment it does. `enterWith` inside an async function does
   * not reach the caller, which is why this is one map handed out early rather than set later.
   */
  const open = new Map<object, unknown>()
  let opening: Promise<void> | undefined
  let close = async () => {}
  /** The provider, its client and the open transaction's handle, once it is open. */
  let current: { provider: DatabaseProvider; client: object; tx: unknown } | undefined

  const begin = () => {
    const provider = getProvider(registry, Database)
    if (!provider) {
      throw new Error(
        "testApp({ database: 'rollback' }) needs a Database provider, and this app has none. Add one to the app under test: app.use(drizzle(db)).",
      )
    }
    const reason = (provider as { [NO_ROLLBACK_TESTS]?: string })[NO_ROLLBACK_TESTS]
    if (reason) throw new Error(reason)
    const client = rawClient(provider.client)

    let release!: () => void
    const finished = new Promise<void>((resolve) => {
      release = resolve
    })
    let ready!: () => void
    let failed!: (error: unknown) => void
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve
      failed = reject
    })

    // the callback waits on `finished`, so the transaction stays open for the whole test
    const running = provider
      .transaction(async (tx) => {
        open.set(client, tx)
        current = { provider, client, tx }
        ready()
        await finished
        throw ROLLBACK
      })
      .then(
        () => undefined,
        (error: unknown) => {
          if (error === ROLLBACK) return
          failed(error)
          throw error
        },
      )

    close = async () => {
      open.clear()
      current = undefined
      release()
      await running
    }
    return started
  }

  const enterRollbackContext = (): RequestContext => {
    const context = enterContext({ requestId: generateRequestId() })
    context.tx = open
    return context
  }

  /**
   * Opens a savepoint for one request and waits until it is open. Postgres aborts a whole
   * transaction when one statement in it fails; inside a savepoint only the savepoint is aborted,
   * and ending it undoes just that, so one failed request cannot break the requests after it.
   * Savepoints of one transaction take turns (see `transaction()`), so requests sent at the same
   * time run one after another.
   */
  const openSavepoint = (context: RequestContext, scope: RequestScope) => {
    if (!current) return Promise.resolve()
    const { provider, client, tx } = current
    let release!: () => void
    const finished = new Promise<void>((resolve) => {
      release = resolve
    })
    // The request's own map: work it started that runs on after its response (events delivered
    // after commit, a file confirmed) still holds it, so ending the savepoint points it back at the
    // test transaction instead of leaving it on a savepoint that no longer exists.
    const joined = new Map(open)
    return new Promise<void>((resolve, reject) => {
      const start = () =>
        provider.transaction(async (savepoint) => {
          joined.set(client, savepoint)
          joined.set(TURN, {})
          context.tx = joined
          resolve()
          await finished
        }, tx)
      const running = typeof tx === 'object' && tx !== null ? queued(tx, start) : start()
      // a failure before the savepoint opened fails the request; one after is the request's own
      // failed statement (releasing an aborted savepoint fails, and the provider rolls back to it)
      running.catch(reject)
      scope.end = async () => {
        joined.set(client, tx)
        joined.delete(TURN)
        release()
        await running.catch(() => {})
      }
    })
  }

  const handle: NonNullable<Registry['testTransaction']> = {
    /** The map is shared, so work joins whether or not the transaction is open yet. */
    async attach(context: RequestContext) {
      context.tx = open
      opening ??= begin()
      await opening
    },
    /** A request: sent through `testApp()`, it runs in a savepoint of its own; otherwise as `attach`. */
    async attachRequest(context: RequestContext) {
      context.tx = open
      opening ??= begin()
      await opening
      const scope = requestScope.getStore()
      if (scope?.owner === handle && !scope.end) await openSavepoint(context, scope)
    },
    async send<T>(request: () => Promise<T>): Promise<T> {
      const scope: RequestScope = { owner: handle }
      try {
        return await requestScope.run(scope, request)
      } finally {
        // ended before the response reaches the test, so the test's next statement sees a usable transaction
        await scope.end?.()
      }
    },
    async ready(startPlugins: () => Promise<void>) {
      await startPlugins()
      opening ??= begin()
      await opening
    },
    /** Called from `testApp()` itself, so the test body's own scope gets the context. */
    enter: enterRollbackContext,
    close: () => close(),
  }
  return handle
}
