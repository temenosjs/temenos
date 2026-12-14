import { createRequire } from 'node:module'
import { openapi } from '@elysiajs/openapi'
import { type AnyElysia, t } from 'elysia'
import type { AppConfig } from '../app/config'

type Hooks = {
  body?: unknown
  query?: unknown
  params?: unknown
  detail?: { security?: unknown[]; hide?: boolean; [key: string]: unknown }
  response?: unknown
  [key: string]: unknown
}
type RouteInfo = { method: string; path: string; hooks?: Hooks }

/** The name of the security scheme private routes reference. */
export const SECURITY_SCHEME = 'bearerAuth'

const errorSchema = (status: number, code: string, description: string) =>
  t.Object(
    {
      statusCode: t.Literal(status),
      error: t.String(),
      message: t.String(),
      code: t.Literal(code),
      requestId: t.String(),
      details: t.Optional(t.Unknown()),
    },
    { description },
  )

const validationFailed = t.Object(
  {
    statusCode: t.Literal(400),
    error: t.String(),
    message: t.String(),
    code: t.Literal('VALIDATION_FAILED'),
    requestId: t.String(),
    fields: t.Array(t.Object({ path: t.String(), message: t.String() })),
  },
  { description: 'Validation failed: every failing field is listed in `fields`' },
)

const hasSchema = (value: unknown) => typeof value === 'object' && value !== null

/**
 * The error responses Temenos adds to every operation (DESIGN §9): 400 for routes with input,
 * 401/403 for login/role, 404 for routes with a path parameter, 500 for all.
 */
export function automaticErrors(route: RouteInfo): Record<number, ReturnType<typeof t.Object>> {
  const hooks = route.hooks ?? {}
  const out: Record<number, ReturnType<typeof t.Object>> = {}
  if (hasSchema(hooks.body) || hasSchema(hooks.query) || hasSchema(hooks.params))
    out[400] = validationFailed
  if ((hooks.detail?.security?.length ?? 0) > 0) {
    out[401] = errorSchema(401, 'UNAUTHORIZED', 'Not logged in')
    if (Array.isArray(hooks.detail?.['x-roles'])) {
      out[403] = errorSchema(
        403,
        'FORBIDDEN',
        `Requires role: ${(hooks.detail['x-roles'] as string[]).join(' or ')}`,
      )
    }
  }
  if (route.path.includes(':')) out[404] = errorSchema(404, 'NOT_FOUND', 'Not found')
  out[500] = errorSchema(
    500,
    'INTERNAL_SERVER_ERROR',
    'Unexpected error; the message is generic, find the cause by requestId in the logs',
  )
  return out
}

let zodToJsonSchema: ((schema: unknown) => unknown) | undefined

/**
 * Zod to JSON Schema for the API reference (ADR-008): dates become ISO strings and nothing throws.
 * Zod is an optional peer dependency, loaded only when a Zod schema is documented.
 */
function mapZod(schema: unknown): unknown {
  if (!zodToJsonSchema) {
    const zod = createRequire(import.meta.url)('zod') as {
      toJSONSchema: (s: unknown, o: unknown) => unknown
    }
    zodToJsonSchema = (s) =>
      zod.toJSONSchema(s, {
        io: 'input',
        unrepresentable: 'any',
        override: ({
          zodSchema,
          jsonSchema,
        }: {
          zodSchema: { _zod: { def: { type: string } } }
          jsonSchema: Record<string, unknown>
        }) => {
          if (zodSchema._zod.def.type === 'date') {
            jsonSchema.type = 'string'
            jsonSchema.format = 'date-time'
          }
        },
      })
  }
  return zodToJsonSchema(schema)
}

/**
 * Serves the API reference (UI at `docs.path`, the OpenAPI document at `<path>/json`) when
 * `docs.enabled`, with Temenos's additions: security scheme, automatic error responses, Zod
 * support. Part of `createApp()`. Hide a route with `detail: { hide: true }`.
 */
export function apiReference<const App extends AnyElysia>(app: App, docs: AppConfig['docs']): App {
  if (!docs.enabled) return app
  const references = () => {
    const result: Record<string, Record<string, { response: Record<number, unknown> }>> = {}
    for (const route of (app as unknown as { getGlobalRoutes(): RouteInfo[] }).getGlobalRoutes()) {
      // The plugin adds the extra statuses into each route's `response` map in place. Routes of one
      // module can share a single map (module `errors`), which would leak one route's statuses
      // into its siblings, so every route gets its own copy first.
      const response = route.hooks?.response
      if (
        route.hooks &&
        typeof response === 'object' &&
        response !== null &&
        !('type' in response) &&
        !('$ref' in response)
      ) {
        route.hooks.response = { ...(response as object) }
      }
      const methods = result[route.path] ?? {}
      methods[route.method.toLowerCase()] = { response: automaticErrors(route) }
      result[route.path] = methods
    }
    return result as never
  }
  const plugin = openapi({
    path: docs.path as '/docs',
    specPath: `${docs.path}/json`,
    provider: 'scalar',
    documentation: {
      info: { title: docs.title ?? 'API', version: docs.version ?? '1.0.0', description: '' },
      components: { securitySchemes: { [SECURITY_SCHEME]: { type: 'http', scheme: 'bearer' } } },
    },
    mapJsonSchema: { zod: mapZod },
    references,
  })
  // The document lists each route once, at the path clients call: `.get('/')` under a prefix is
  // served at `/books` as well as `/books/`, and `tmn routes` shows `/books`, so the document does too
  // (a client generator or a contract test that reads `/books/` would call a path nobody documents).
  const spec = (
    plugin as unknown as { routes: { method: string; path: string; handler: Handler }[] }
  ).routes.find((r) => r.method === 'GET' && r.path === `${docs.path}/json`)
  if (spec) {
    const original = spec.handler
    const seen = new WeakSet<object>()
    spec.handler = function openAPISchema(...args: unknown[]) {
      const doc = original(...args) as { paths?: Record<string, Record<string, unknown>> }
      if (doc && typeof doc === 'object' && !seen.has(doc)) {
        if (doc.paths) doc.paths = withoutTrailingSlash(doc.paths)
        seen.add(doc)
      }
      return doc
    }
  }
  // typed as the app itself: the reference routes are not part of the API types Eden sees
  return app.use(plugin as unknown as AnyElysia) as unknown as App
}

type Handler = (...args: unknown[]) => unknown

/** `/books/` becomes `/books`; where both exist their methods merge, the one without the slash wins. */
export function withoutTrailingSlash<T>(paths: Record<string, Record<string, T>>) {
  const out: Record<string, Record<string, T>> = {}
  for (const [path, methods] of Object.entries(paths)) {
    const key = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
    out[key] = key === path ? { ...out[key], ...methods } : { ...methods, ...out[key] }
  }
  return out
}
