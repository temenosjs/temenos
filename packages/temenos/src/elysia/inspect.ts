import type { AnyElysia } from 'elysia'
import { automaticErrors } from './openapi'

type Hooks = {
  body?: unknown
  query?: unknown
  params?: unknown
  response?: unknown
  detail?: { security?: unknown[]; hide?: boolean; tags?: string[]; [key: string]: unknown }
}
type RouteInfo = { method: string; path: string; hooks?: Hooks }

/** One route as `tmn routes` shows it. */
export interface RouteSummary {
  method: string
  path: string
  /**
   * `public`, `login` (any logged-in user), `role` (see `roles`) or `internal` (only other
   * services of the system, `routes(prefix, { internal: true })`).
   */
  access: 'public' | 'login' | 'role' | 'internal'
  roles: string[]
  /** The OpenAPI tag: the module's name for module routes. Empty for routes without one. */
  tag: string
  /** Which inputs the route validates. */
  input: { body: boolean; query: boolean; params: boolean }
  /** Documented error responses as `status CODE`, automatic ones included. */
  errors: string[]
  hidden: boolean
}

const present = (value: unknown) => typeof value === 'object' && value !== null

type CodeSchema = { const?: unknown; anyOf?: CodeSchema[] }

/** The error code a response schema documents; several codes for one status come back as `A|B`. */
function codeOf(schema: unknown): string | undefined {
  const code = (schema as { properties?: { code?: CodeSchema } } | undefined)?.properties?.code
  if (typeof code?.const === 'string') return code.const
  const codes = (code?.anyOf ?? []).map((c) => c.const).filter((c) => typeof c === 'string')
  return codes.length > 0 ? codes.join('|') : undefined
}

function errorsOf(route: RouteInfo): string[] {
  const found = new Map<number, string>()
  const own = route.hooks?.response
  if (present(own) && !('type' in (own as object)) && !('$ref' in (own as object))) {
    for (const [status, schema] of Object.entries(own as object)) {
      const code = codeOf(schema)
      if (Number(status) >= 400 && code) found.set(Number(status), code)
    }
  }
  for (const [status, schema] of Object.entries(automaticErrors(route))) {
    const code = codeOf(schema)
    if (code && !found.has(Number(status))) found.set(Number(status), code)
  }
  return [...found].sort(([a], [b]) => a - b).map(([status, code]) => `${status} ${code}`)
}

/** Every route of the app (Elysia internals stay in this folder). */
export function describeRoutes(app: AnyElysia): RouteSummary[] {
  const all = (app as unknown as { getGlobalRoutes(): RouteInfo[] }).getGlobalRoutes()
  return all
    .map((route): RouteSummary => {
      const detail = route.hooks?.detail
      const roles = Array.isArray(detail?.['x-roles']) ? (detail['x-roles'] as string[]) : []
      const secured = (detail?.security?.length ?? 0) > 0
      return {
        method: route.method.toUpperCase(),
        path: route.path.length > 1 ? route.path.replace(/\/$/, '') : route.path,
        access:
          detail?.['x-internal'] === true
            ? 'internal'
            : !secured
              ? 'public'
              : roles.length > 0
                ? 'role'
                : 'login',
        roles,
        tag: detail?.tags?.[0] ?? '',
        input: {
          body: present(route.hooks?.body),
          query: present(route.hooks?.query),
          params: present(route.hooks?.params),
        },
        errors: errorsOf(route),
        hidden: detail?.hide === true,
      }
    })
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
}

/** The path that serves the OpenAPI document (`/docs/json`), or `undefined` when the docs are off. */
export function specPathOf(app: AnyElysia): string | undefined {
  const all = (app as unknown as { getGlobalRoutes(): RouteInfo[] }).getGlobalRoutes()
  return all.find(
    (r) => r.method.toUpperCase() === 'GET' && r.path.endsWith('/json') && r.hooks?.detail?.hide,
  )?.path
}
