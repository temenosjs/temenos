import { createRequire } from 'node:module'
import { openapi } from '@elysiajs/openapi'
import { type AnyElysia, t } from 'elysia'
import type { AppConfig } from '../app/config'
import { OPENAPI_KEY, type OpenAPIAdditions } from '../plugins/define-plugin'
import { registryOf } from '../plugins/registry'
import { quietDefaults, withQuietDefaults } from '../schemas/quiet-default'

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
 * The error responses Temenos JS adds to every operation (DESIGN §9): 400 for routes with input,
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
 * `docs.enabled`, with Temenos JS's additions: security scheme, automatic error responses, Zod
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
    // the plugin caches its document until a route is added; each one is finished once
    const finished = new WeakMap<object, OpenAPIDocument | Promise<OpenAPIDocument>>()
    spec.handler = function openAPISchema(...args: unknown[]) {
      const doc = original(...args) as OpenAPIDocument
      if (!doc || typeof doc !== 'object') return doc
      let done = finished.get(doc)
      if (!done) {
        if (doc.paths) {
          restoreQuietDefaults(app, doc.paths)
          doc.paths = withoutTrailingSlash(doc.paths)
        }
        const additions = pluginAdditions(app)
        done = additions.length === 0 ? doc : addPluginDocs(app, doc, additions)
        finished.set(doc, done)
      }
      return done
    }
  }
  // typed as the app itself: the reference routes are not part of the API types Eden sees
  return app.use(plugin as unknown as AnyElysia) as unknown as App
}

type Handler = (...args: unknown[]) => unknown

type OpenAPIDocument = {
  paths?: Record<string, Record<string, unknown>>
  components?: Record<string, Record<string, unknown>>
  tags?: { name: string; description?: string }[]
}

type Additions = { plugin: string; get: () => OpenAPIAdditions | Promise<OpenAPIAdditions> }

/** The `openapi` hooks of the plugins the app uses, in `.use()` order. */
function pluginAdditions(app: AnyElysia): Additions[] {
  const store = (app as unknown as { store?: Record<string, unknown> }).store ?? {}
  return Object.entries(store)
    .filter(([key, value]) => key.startsWith(OPENAPI_KEY) && typeof value === 'function')
    .map(([key, value]) => ({
      plugin: key.slice(OPENAPI_KEY.length),
      get: value as Additions['get'],
    }))
}

/**
 * Adds what plugins document to the document (`definePlugin({ openapi })`). What the app already has
 * wins. A plugin whose hook throws is left out and logged, so the rest of the reference still loads.
 */
async function addPluginDocs(
  app: AnyElysia,
  doc: OpenAPIDocument,
  all: Additions[],
): Promise<OpenAPIDocument> {
  for (const { plugin, get } of all) {
    let added: OpenAPIAdditions
    try {
      added = await get()
    } catch (error) {
      registryOf(app)?.logger.warn(
        `plugin '${plugin}' could not add its routes to the API reference`,
        { plugin, err: error },
      )
      continue
    }
    mergeOpenAPI(doc, added)
  }
  return doc
}

/** Merges `added` into `doc` in place; paths, methods, components and tags already there win. */
export function mergeOpenAPI(doc: OpenAPIDocument, added: OpenAPIAdditions): OpenAPIDocument {
  if (added.paths) {
    const paths = doc.paths ?? {}
    doc.paths = paths
    for (const [path, methods] of Object.entries(added.paths)) {
      paths[path] = { ...methods, ...paths[path] }
    }
  }
  if (added.components) {
    const components = doc.components ?? {}
    doc.components = components
    for (const [section, entries] of Object.entries(added.components)) {
      components[section] = { ...entries, ...components[section] }
    }
  }
  if (added.tags?.length) {
    // a copy: the document's own list can be the app config's
    const tags = [...(doc.tags ?? [])]
    doc.tags = tags
    for (const tag of added.tags) if (!tags.some((t) => t.name === tag.name)) tags.push({ ...tag })
  }
  return doc
}

type Parameter = { name?: string; in?: string; schema?: unknown }

/**
 * The query defaults Temenos JS applies itself (`listQuery`'s `page`/`limit`, ADR-144) are not
 * enumerable, so the plugin's copy of each schema leaves them out; they go back into the document
 * here, in the place they had, so the API reference reads as before.
 */
function restoreQuietDefaults(app: AnyElysia, paths: Record<string, Record<string, unknown>>) {
  for (const route of (app as unknown as { getGlobalRoutes(): RouteInfo[] }).getGlobalRoutes()) {
    const query = route.hooks?.query as { properties?: Record<string, unknown> } | undefined
    if (quietDefaults(query).length === 0 || !query?.properties) continue
    const path = route.path.replace(/:([^/]+)/g, '{$1}')
    const operation = paths[path]?.[route.method.toLowerCase()] as
      | { parameters?: Parameter[] }
      | undefined
    for (const parameter of operation?.parameters ?? []) {
      if (parameter.in !== 'query' || !parameter.name) continue
      const original = query.properties[parameter.name]
      if (original) parameter.schema = withQuietDefaults(original, parameter.schema)
    }
  }
}

/** `/books/` becomes `/books`; where both exist their methods merge, the one without the slash wins. */
export function withoutTrailingSlash<T>(paths: Record<string, Record<string, T>>) {
  const out: Record<string, Record<string, T>> = {}
  for (const [path, methods] of Object.entries(paths)) {
    const key = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
    out[key] = key === path ? { ...out[key], ...methods } : { ...methods, ...out[key] }
  }
  return out
}
