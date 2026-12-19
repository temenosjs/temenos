import { Elysia } from 'elysia'
import { markSync } from './sync-hook'

/** Requests whose handler (or a hook before it) wrote `set.status` itself. */
const chosen = new WeakSet<object>()
/** Requests still running their handler: only writes made by then are a choice. */
const open = new WeakSet<object>()

/**
 * Elysia starts every request with `set.status = 200`, so `200` alone cannot tell a handler that
 * chose `200` from one that chose nothing. For a POST or DELETE (the only methods whose default
 * changes) the status becomes an accessor that notes a write. Other methods pay nothing.
 *
 * After the handler, Elysia's response validation writes the status it validated against
 * (`set.status = 200` for a route with a `response` schema), which is not a choice: the
 * `afterHandle` hook below, which runs before that validation, closes the window.
 */
const watchStatus = ({ request, set }: { request: Request; set: { status?: number | string } }) => {
  const method = request.method
  if (method !== 'POST' && method !== 'DELETE') return
  let status = set.status
  open.add(set)
  Object.defineProperty(set, 'status', {
    configurable: true,
    enumerable: true,
    get() {
      return status
    },
    set(value: number | string | undefined) {
      if (open.has(set)) chosen.add(set)
      status = value
    },
  })
}

const closeWatch = ({ set }: { set: object }) => {
  open.delete(set)
}

/**
 * Response defaults of `createApp()` that Elysia does not provide itself:
 *  - a POST that did not choose a status answers `201`
 *  - a DELETE whose handler returned nothing (and chose no status) answers `204`
 *
 * A status the handler chose always wins, `200` included: `set.status = 200` or
 * `status(200, value)` on a POST answers `200` (ADR-139).
 *
 * Date serialization and removal of fields that are not in the response schema are Elysia's own.
 *
 * A handler that returned a `Response` chose its own status, headers and body — a mounted
 * third-party handler (Better Auth's, a webhook's) is the usual case — so it is left alone.
 * Rewriting its `200` to `201` would break the client that handler was written for (ADR-037).
 *
 * This must be `mapResponse`: setting the status in `onAfterHandle` makes Elysia look for a `201`
 * response schema, find none and skip filtering, which would leak fields. By `mapResponse` the body
 * is already validated and filtered.
 */
export const responseDefaults = new Elysia({ name: 'temenos:response-defaults' }).mapResponse(
  { as: 'global' },
  ({ request, set, responseValue }) => {
    if (responseValue instanceof Response || isCustomStatus(responseValue)) return
    if (chosen.has(set)) return
    if (set.status !== undefined && set.status !== 200) return
    if (request.method === 'POST') set.status = 201
    else if (request.method === 'DELETE' && responseValue === undefined) set.status = 204
  },
)

// Added without chaining, so the plugin's type (and the type of every app) stays as it was.
responseDefaults.onRequest(watchStatus as never)
responseDefaults.onAfterHandle({ as: 'global' }, closeWatch)
markSync(responseDefaults, 'request', watchStatus as never)
markSync(responseDefaults, 'afterHandle', closeWatch as never)

/** `status(code, value)`: the handler named its status, which Elysia applies after this hook. */
function isCustomStatus(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { constructor?: { name?: string } }).constructor?.name ===
      'ElysiaCustomStatusResponse'
  )
}
