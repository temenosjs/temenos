import { workEnded, workStarted } from '../app/event-loop'
import { type AuthUser, type CurrentEvent, getContext, noteEvent, runWithContext } from '../context'
import { generateRequestId } from '../context/request-id'
import { bindLogger } from '../logger'
import { bindRegistry, type Registry } from './registry'

/**
 * Runs `fn` as work of the app outside a request (an event listener, a job): with a request
 * context of its own, the app's logger and registry, and the user the work was started for.
 */
export function runBound<T>(
  registry: Registry,
  who: {
    requestId?: string | null | undefined
    userId?: string | null | undefined
    /** The whole user, when known (a signed claim); wins over `userId`. */
    user?: AuthUser | null | undefined
    /** The tenant the work was started for (a broker message's signed tenant). */
    tenantId?: string | null | undefined
    /** The event a listener runs for: `currentEvent()` answers it. */
    event?: CurrentEvent | undefined
    /** What it is (`job send-reminder`), named when the event loop is blocked meanwhile. */
    work?: string
  },
  fn: () => Promise<T>,
): Promise<T> {
  return runWithContext(
    {
      requestId: who.requestId ?? generateRequestId(),
      user: who.user ?? (who.userId ? ({ id: who.userId } as AuthUser) : null),
      tenantId: who.tenantId ?? null,
    },
    async () => {
      const context = getContext()
      if (context) {
        bindRegistry(context, registry)
        bindLogger(context, registry.logger)
        if (who.event) noteEvent(context, who.event)
        // in `testApp({ database: 'rollback' })` a job or listener joins the test's transaction, as a request does:
        // it sees the rows the test wrote, and what it writes is rolled back with them
        await registry.testTransaction?.attach(context)
      }
      const work = who.work === undefined ? undefined : workStarted(registry, who.work)
      try {
        return await fn()
      } finally {
        workEnded(registry, work)
      }
    },
  )
}
