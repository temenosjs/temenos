import { Elysia } from 'elysia'
import { type AuthUser, definePlugin } from 'temenos'

/** The request phases the header can list, in the order a request goes through them. */
export type ServerTimingPhase =
  | 'request'
  | 'parse'
  | 'transform'
  | 'beforeHandle'
  | 'handle'
  | 'afterHandle'
  | 'error'
  | 'mapResponse'

/** What `allow` is told about the request. */
export interface ServerTimingRequest {
  /** The incoming request (headers, method, URL). */
  request: Request
  /** The path, without the query. */
  path: string
  /** The logged-in user, or `null`. */
  user: AuthUser | null
}

/** Options of `serverTiming()`. All are optional. */
export interface ServerTimingOptions {
  /**
   * Whether the header is added at all. When off, nothing is registered and requests cost nothing
   * extra. Default: on, except when `NODE_ENV` is `production`.
   */
  enabled?: boolean
  /**
   * Which requests get the header, when it is enabled: `true`, `false`, or a function that answers
   * for one request (it runs as the response is written, so `user` is known). Default: every request.
   * A function that throws or does not return `true` (a promise, say) means no header.
   */
  allow?: boolean | ((request: ServerTimingRequest) => boolean)
  /** Leave phases out of the header (`{ parse: false }`). Every phase and `total` are listed by default. */
  trace?: Partial<Record<ServerTimingPhase | 'total', boolean>>
  /**
   * Also list each hook inside a phase, as `<phase>.<index>.<hook name>` (`beforeHandle.2.auth`).
   * Default `false`: one entry per phase.
   */
  hooks?: boolean
}

const PHASES = [
  'request',
  'parse',
  'transform',
  'beforeHandle',
  'afterHandle',
  'error',
  'mapResponse',
] as const

/** Durations in milliseconds, to the microsecond. */
const ms = (value: number) => Math.round(value * 1000) / 1000

/** A hook's name as a header token (`anonymous` for one without a name). */
const token = (name: string | undefined) =>
  (name ?? '').replace(/[^A-Za-z0-9_.-]/g, '') || 'anonymous'

/**
 * Adds a [`Server-Timing`](https://developer.mozilla.org/docs/Web/HTTP/Headers/Server-Timing)
 * header to every response: how long each phase of the request took (`request`, `parse`,
 * `transform`, `beforeHandle`, `handle`, `afterHandle`, `error`, `mapResponse`) and the `total`, in
 * milliseconds. Browsers show it in the network panel's Timing tab.
 *
 * Built on Elysia's trace API, like Elysia's own server-timing plugin, with the same option names.
 * It is off in production unless `enabled` says otherwise: the header tells anyone how long your
 * code takes, so when you turn it on there, limit it with `allow`.
 *
 * @example
 * // src/app.ts
 * import { serverTiming } from '@temenosjs/server-timing'
 *
 * export const app = createApp()
 *   .use(serverTiming()) // before your modules: routes added earlier are not timed
 *   .use(loanModule)
 *
 * // in production, for admins only (`role` declared on AuthUser in your app)
 * serverTiming({ enabled: true, allow: ({ user }) => user?.role === 'admin' })
 */
export function serverTiming(options: ServerTimingOptions = {}) {
  const enabled = options.enabled ?? process.env.NODE_ENV !== 'production'
  const allow = options.allow ?? true
  const listed = (phase: ServerTimingPhase | 'total') => options.trace?.[phase] !== false
  const hooks = options.hooks === true

  return definePlugin({
    name: 'server-timing',
    temenos: '^1',
    routes: () => {
      const app = new Elysia({ name: 'temenos-server-timing' })
      if (!enabled || allow === false) return app
      return app.trace({ as: 'global' }, (lifecycle) => {
        const { context, set } = lifecycle
        const entries: string[] = []
        // Elysia can report a phase that ended in an error twice; the first one counts
        const done = new Set<string>()
        const add = (phase: string, lines: string[]) => {
          if (done.has(phase)) return
          done.add(phase)
          entries.push(...lines)
        }
        let start: number | undefined

        lifecycle.onRequest(({ begin }) => {
          start = begin
        })
        for (const phase of PHASES) {
          if (!listed(phase)) continue
          const on = lifecycle[`on${phase[0]?.toUpperCase()}${phase.slice(1)}` as 'onRequest']
          on(({ total, onEvent, onStop }) => {
            if (total === 0) return
            const inner: string[] = []
            if (hooks) {
              onEvent(({ name, index, onStop: stopped }) => {
                stopped(({ elapsed }) => {
                  inner.push(`${phase}.${index}.${token(name)};dur=${ms(elapsed)}`)
                })
              })
            }
            onStop(({ elapsed }) => {
              add(phase, [...inner, `${phase};dur=${ms(elapsed)}`])
            })
          })
        }
        if (listed('handle')) {
          lifecycle.onHandle(({ onStop }) => {
            onStop(({ elapsed }) => {
              add('handle', [`handle;dur=${ms(elapsed)}`])
            })
          })
        }
        // the header is written when the response is mapped, before it is sent
        lifecycle.onMapResponse(({ onStop }) => {
          onStop(({ end }) => {
            if (!allowed(allow, context)) return
            const all =
              listed('total') && start !== undefined
                ? [...entries, `total;dur=${ms(end - start)}`]
                : entries
            if (all.length > 0) set.headers['server-timing'] = all.join(', ')
          })
        })
      })
    },
  })()
}

function allowed(allow: ServerTimingOptions['allow'], context: object): boolean {
  if (typeof allow !== 'function') return allow !== false
  const { request, path, user } = context as {
    request: Request
    path: string
    user?: AuthUser | null
  }
  try {
    return allow({ request, path, user: user ?? null }) === true
  } catch {
    return false
  }
}
