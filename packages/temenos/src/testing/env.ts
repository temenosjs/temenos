/**
 * Runs `load` with these environment variables set, then puts the old values back. For a test of
 * several services in one process (`testSystem`) when each reads its own settings at import, such
 * as a database per service: import each app inside its own `withEnv`. A value `undefined` unsets
 * the variable while `load` runs. Imports are cached: import each app once, inside `withEnv`.
 *
 * @example
 * import { testSystem, withEnv } from 'temenos/testing'
 *
 * const { app: orders } = await withEnv({ DATABASE_URL: ordersTestUrl }, () => import('@shop/orders'))
 * const { app: stock } = await withEnv({ DATABASE_URL: stockTestUrl }, () => import('@shop/inventory'))
 * const system = testSystem({ orders, inventory: stock })
 */
export async function withEnv<T>(
  vars: Readonly<Record<string, string | undefined>>,
  load: () => T | Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await load()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
