import { enterContext, generateRequestId, type RequestContext } from '../context'
import { rawClient } from '../database/database'
import { Database } from '../plugins/contracts'
import { getProvider, type Registry } from '../plugins/registry'

/** Thrown to roll the test transaction back; never leaves this module. */
const ROLLBACK = Symbol('temenos.rollback')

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

  const begin = () => {
    const provider = getProvider(registry, Database)
    if (!provider) {
      throw new Error(
        "testApp({ database: 'rollback' }) needs a Database provider, and this app has none. Add one to the app under test: app.use(drizzle(db)).",
      )
    }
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

  return {
    /** The map is shared, so a request joins whether or not the transaction is open yet. */
    async attach(context: RequestContext) {
      context.tx = open
      opening ??= begin()
      await opening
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
}
