import { logger } from 'temenos'

/**
 * Whether the outbox table has the `tenant_id` column (added in ADR-130), asked once. A table made
 * before it still works: events are stored without their tenant, with one warning to migrate. The
 * question is asked on the caller's own connection (inside its transaction when there is one), so
 * it never waits for a second connection from the pool.
 */
export function tenantColumn(
  table: string,
  ask: (tx?: unknown) => PromiseLike<boolean>,
): (tx?: unknown, dropping?: boolean) => Promise<boolean> {
  let answer: Promise<boolean> | undefined
  let warned = false
  return async (tx, dropping = false) => {
    answer ??= Promise.resolve(ask(tx)).catch((error: unknown) => {
      answer = undefined
      throw error
    })
    const found = await answer
    if (!found && dropping && !warned) {
      warned = true
      logger.warn(
        `the outbox table '${table}' has no tenant_id column, so events are delivered with no tenant. Generate and run a migration (tmn db generate, then tmn db migrate) to add it.`,
      )
    }
    return found
  }
}
