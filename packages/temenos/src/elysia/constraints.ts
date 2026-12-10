import type { AnyElysia } from 'elysia'
import { type ConstraintFactory, constraintFactories } from './macros'

type RouteInfo = {
  hooks?: { response?: unknown; standaloneValidator?: readonly { response?: unknown }[] }
}

/** Response maps of a route: its own, plus those from guards and macros (route-level `errors`). */
function responseMaps(route: RouteInfo): unknown[] {
  return [route.hooks?.response, ...(route.hooks?.standaloneValidator ?? []).map((v) => v.response)]
}

const cache = new WeakMap<object, { routes: number; byName: Map<string, ConstraintFactory> }>()

/**
 * The `errors({...})` entry declared for a database constraint anywhere in this app: in a module's
 * `errors` option or a route's. Built from the app's routes on first use and again when routes are
 * added, so two apps never share it.
 */
export function constraintError(app: AnyElysia, constraint: string): ConstraintFactory | undefined {
  const routes = (app as unknown as { routes: RouteInfo[] }).routes
  let entry = cache.get(app)
  if (!entry || entry.routes !== routes.length) {
    const byName = new Map<string, ConstraintFactory>()
    for (const route of routes) {
      for (const response of responseMaps(route)) {
        if (!response || typeof response !== 'object') continue
        for (const schema of Object.values(response)) {
          for (const factory of constraintFactories(schema)) {
            if (!byName.has(factory.constraint)) byName.set(factory.constraint, factory)
          }
        }
      }
    }
    entry = { routes: routes.length, byName }
    cache.set(app, entry)
  }
  return entry.byName.get(constraint)
}
