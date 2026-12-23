import type { Elysia } from 'elysia'
import { quietDefaults } from '../schemas/quiet-default'
import { type ValidationIssue, ValidationIssuesError } from '../validation/issues'
import { friendlyMessage } from '../validation/messages'
import { isTypeBoxSchema, type TypeBoxSchema, trimBySchema } from '../validation/trim'
import { errorResponse } from './error-response'
import { foldBracketKeys, nestedQueryFields } from './list-query'
import { routeFor } from './route-method'

interface RawError {
  path: string
  message: string
  schema?: unknown
  value?: unknown
}

function toPath(raw: string, location: string): string {
  const path = raw.replace(/^\//, '').replaceAll('/', '.')
  return path === '' ? location : path
}

type Location = 'body' | 'query' | 'params' | 'headers' | 'cookie'

/**
 * Elysia reports a failed constraint on a coerced number (`t.Numeric({ minimum: 1 })`, or a
 * `t.Number` in `query`/`params`) with type `property` and no path, and only the first failure.
 * Finds the field by matching the offending value against the request's own values.
 */
function locatePropertyError(
  error: { value?: unknown; valueError?: RawError },
  inputs: Partial<Record<Location, unknown>>,
): ValidationIssue | undefined {
  const message = error.valueError ? friendlyMessage(error.valueError) : undefined
  if (!message) return undefined
  for (const location of ['query', 'params'] as const) {
    const input = inputs[location]
    if (typeof input !== 'object' || input === null) continue
    for (const [key, raw] of Object.entries(input)) {
      if (
        raw === error.value ||
        (typeof raw === 'string' && raw.trim() !== '' && Number(raw) === error.value)
      ) {
        return { path: key, message }
      }
    }
  }
  return { path: 'query', message }
}

function toIssues(error: { type?: string; all?: RawError[]; message?: string }): ValidationIssue[] {
  const location = error.type ?? 'body'
  const seen = new Set<string>()
  const issues: ValidationIssue[] = []
  for (const raw of error.all ?? []) {
    const path = toPath(raw.path ?? '', location)
    const message =
      raw.value === undefined
        ? path === location
          ? `Request ${location} is required`
          : 'Required'
        : friendlyMessage({ message: raw.message, schema: raw.schema })
    const key = `${path}\u0000${message}`
    if (seen.has(key)) continue
    seen.add(key)
    issues.push({ path, message })
  }
  return issues
}

function failure(
  issues: readonly ValidationIssue[],
  set: { status?: number | string; headers: Record<string, unknown> },
) {
  return errorResponse(
    400,
    { message: 'Validation failed', code: 'VALIDATION_FAILED', fields: issues },
    set,
  )
}

interface RouteInput {
  /** The parts whose strings are trimmed. */
  schemas: ['body' | 'query' | 'params', TypeBoxSchema][]
  /** Query fields declared as objects: `listQuery`'s `?filter[field]=` folds into them. */
  nested: ReturnType<typeof nestedQueryFields>
  /** Query defaults Elysia does not apply itself (`listQuery`'s `page`/`limit`, ADR-144). */
  defaults: ReturnType<typeof quietDefaults>
}

/**
 * Validation defaults of `createApp()`: trims strings before validation (opt out per field with
 * `trim: false` or `secret: true`) and answers invalid requests with a `400 VALIDATION_FAILED`
 * body that lists every failing field. Stripping unknown fields and coercing query/params come from Elysia.
 */
export function validationDefaults<const App extends Elysia>(app: App): App {
  /** What each route needs, looked up once per route. */
  const routes = new Map<string, RouteInput>()
  return (
    app
      .onTransform({ as: 'global' }, (ctx) => {
        const c = ctx as unknown as {
          route: string
          request: Request
          body: unknown
          query: unknown
          params: unknown
        }
        const key = `${c.request.method} ${c.route}`
        let input = routes.get(key)
        if (input === undefined) {
          const route = routeFor(
            (
              app as unknown as {
                routes: { method: string; path: string; hooks?: Record<string, unknown> }[]
              }
            ).routes,
            c.request.method,
            c.route,
          )
          const schemas: RouteInput['schemas'] = []
          for (const part of ['body', 'query', 'params'] as const) {
            const schema = route?.hooks?.[part]
            if (isTypeBoxSchema(schema)) schemas.push([part, schema])
          }
          input = {
            schemas,
            nested: nestedQueryFields(route?.hooks?.query),
            defaults: quietDefaults(route?.hooks?.query),
          }
          routes.set(key, input)
        }
        const { schemas, nested, defaults } = input
        if (nested?.size && c.query !== undefined) c.query = foldBracketKeys(c.query, nested)
        if (defaults?.length && typeof c.query === 'object' && c.query !== null) {
          const query = c.query as Record<string, unknown>
          for (const [field, value] of defaults)
            if (query[field] === undefined) query[field] = value
        }
        for (const [part, schema] of schemas) {
          if (c[part] === undefined) continue
          // Bun's router hands Elysia path params whose properties cannot be redefined, and
          // Elysia's schema defaults redefine them: every route with a `params` schema answered
          // 500 when served over a socket (elysiajs/elysia#2045). A plain copy has none of that.
          if (part === 'params') c.params = { ...(c.params as object) }
          c[part] = trimBySchema(schema, c[part])
        }
      })
      // Name every context property this handler uses. A rest spread (`...request`) that is then
      // passed on makes Elysia build the whole context for *every* request, cookie jar included:
      // about 0.9 µs per request on a route that never looks at a cookie (ADR-030).
      .onError({ as: 'global' }, ({ code, error, set, query, params, request }) => {
        if (error instanceof ValidationIssuesError) return failure(error.issues, set as never)
        if (code !== 'VALIDATION') return
        const e = error as unknown as { type?: string; all?: RawError[] }
        if (e.type === 'response') return // a bug in the handler, not the client's fault
        if (e.type === 'property') {
          const issue = locatePropertyError(e as { value?: unknown; valueError?: RawError }, {
            query,
            params,
          })
          if (issue) return failure([issue], set as never)
        }
        // a missing body fails every required property at once; say it once instead
        const sent = request?.headers.get('content-type')
        if (e.type === 'body' && ((e as { value?: unknown }).value === undefined || !sent)) {
          return failure([{ path: 'body', message: 'Request body is required' }], set as never)
        }
        return failure(toIssues(e), set as never)
      }) as unknown as App
  )
}
