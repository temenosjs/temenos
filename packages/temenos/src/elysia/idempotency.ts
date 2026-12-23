import { createHash } from 'node:crypto'
import type { AnyElysia } from 'elysia'
import { cacheOf } from '../cache'
import { currentTenant, currentUser } from '../context'
import { HttpException } from '../errors'
import type { CacheProvider } from '../plugins/contracts'
import { currentRegistry } from '../plugins/registry'

/** How long an answer is remembered, in seconds. */
const KEEP_SECONDS = 24 * 60 * 60
/** How long a request may run before another one with its key is let through (a crash frees the key). */
const CLAIM_SECONDS = 10 * 60
/** The largest answer that is remembered, in bytes of JSON. */
const MAX_STORED_BYTES = 256 * 1024
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/

type RouteInfo = { method: string; path: string; hooks?: { detail?: Record<string, unknown> } }
/** What the first request with a key left behind. */
interface Stored {
  /** Hash of the request body, to tell a retry from a different request using the same key. */
  hash: string
  status: number
  body: unknown
}
/** The request that owns a key, until it is answered or fails. */
interface Claim {
  claim: string
  stored: string
  hash: string
  cache: CacheProvider
  /** Set when the answer is known (in `mapResponse`); acted on once it has been sent. */
  outcome?: { status: number; json: string } | 'release'
}

/**
 * The parsed body, if the route parsed one. Elysia reads each hook's source to decide what to parse
 * for a route: a global hook that named `body`, or took the whole context as a parameter, would make
 * every route parse its body, and a mounted third-party handler (or a webhook) would then find its
 * raw body already consumed. So the hook names only `request`, `route` and `set`, and reaches the
 * context through `arguments` and the field through a computed name.
 */
const BODY = ['bo', 'dy'].join('')
const parsedBody = (context: unknown): unknown => (context as Record<string, unknown>)[BODY]

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

/**
 * `Idempotency-Key` for `createApp()` (DESIGN §7, ADR-058). A POST that carries the header (or any
 * route with `idempotent: true`) runs once per key: the first answer is remembered for 24 hours and
 * sent again for a retry, marked `Idempotent-Replayed: true`. Another body under the same key is
 * `422 IDEMPOTENCY_KEY_REUSED`; the same key while the first request still runs is
 * `409 IDEMPOTENCY_IN_PROGRESS`. Only successful answers are remembered; a failed request frees the
 * key so the client can retry. State lives in the app's `Cache` provider (shared with Redis); if the
 * cache fails the request simply runs.
 */
export function idempotency<const App extends AnyElysia>(app: App): App {
  const claims = new WeakMap<Request, Claim>()
  const marks = new Map<string, boolean | undefined>()

  const markOf = (method: string, route: string): boolean | undefined => {
    const id = `${method} ${route}`
    if (marks.has(id)) return marks.get(id)
    const found = (app as unknown as { routes: RouteInfo[] }).routes.find(
      (r) => (r.method === method || r.method === 'ALL') && r.path === route,
    )
    const detail = found?.hooks?.detail
    const mark = detail?.['x-idempotent'] as boolean | undefined
    // a webhook has its own replay protection
    const value = detail?.['x-webhook'] ? false : mark
    marks.set(id, value)
    return value
  }

  const release = async (claim: Claim): Promise<undefined> => {
    await Promise.all([claim.cache.delete(claim.claim), claim.cache.delete(claim.stored)]).catch(
      () => {},
    )
    return undefined
  }

  /** Stores the answer. Resolves to nothing: a `mapResponse` hook that returned a value would replace the response. */
  const remember = async (owned: Claim, status: number, json: string): Promise<undefined> => {
    try {
      const record: Stored = { hash: owned.hash, status, body: JSON.parse(json) }
      await owned.cache.set(owned.stored, record, { ttl: KEEP_SECONDS })
    } catch (error) {
      currentRegistry()?.logger.warn('idempotency store failed; the answer is not remembered', {
        err: error,
      })
      await release(owned)
    }
    return undefined
  }

  /** Claims the key of a request that carries one, or answers with the remembered response. */
  const claimKey = async (
    request: Request,
    route: string,
    set: { status?: number | string; headers: Record<string, string> },
    header: string,
    context: unknown,
  ): Promise<unknown> => {
    if (!KEY_PATTERN.test(header)) {
      throw new HttpException('Idempotency-Key must be 1 to 255 printable characters', 400, {
        code: 'INVALID_IDEMPOTENCY_KEY',
      })
    }
    const registry = currentRegistry()
    if (!registry) return
    const cache = cacheOf(registry)
    if (!cache.increment) return // a provider that cannot count cannot claim a key atomically

    const user = currentUser()
    // per user and tenant: another caller (or the same person in another workspace) sending the same
    // key never gets this one's answer
    // the path as asked, not the route's pattern: the same key on `/books/1/loans` and
    // `/books/2/loans` is two requests, and the second must not get the first one's answer
    const url = request.url
    const from = url.indexOf('/', url.indexOf('//') + 2)
    const asked = from === -1 ? '/' : url.slice(from)
    const scope = sha(
      `${user?.id ?? 'anonymous'}\n${currentTenant() ?? ''}\n${request.method} ${route}\n${asked}\n${header}`,
    )
    const claim = `temenos:idem:claim:${scope}`
    const stored = `temenos:idem:done:${scope}`
    const hash = sha(JSON.stringify(parsedBody(context) ?? null))
    try {
      const done = (await cache.get(stored)) as Stored | undefined
      if (done) {
        if (done.hash !== hash) {
          throw new HttpException(
            'This Idempotency-Key was already used with a different request',
            422,
            { code: 'IDEMPOTENCY_KEY_REUSED' },
          )
        }
        set.status = done.status
        set.headers['idempotent-replayed'] = 'true'
        return done.body
      }
      const count = await cache.increment(claim, { ttl: CLAIM_SECONDS })
      if (count > 1) {
        throw new HttpException(
          'A request with this Idempotency-Key is still being handled; retry shortly',
          409,
          { code: 'IDEMPOTENCY_IN_PROGRESS' },
        )
      }
      claims.set(request, { claim, stored, hash, cache })
    } catch (error) {
      if (error instanceof HttpException) throw error
      // a cache that fails must not fail the request: it runs, unprotected
      registry.logger.warn('idempotency store failed; the request runs without protection', {
        err: error,
      })
    }
    return undefined
  }

  return (
    app
      // The hooks name only the context fields they use (no whole `ctx`, no `body`): Elysia reads each
      // hook's source to decide what to parse, and a hook that asked for the body would consume it
      // before a mounted handler could read it.
      // Not `async`: most requests carry no key and leave here without building a promise.
      .onBeforeHandle({ as: 'global' }, function ({
        request,
        route,
        set,
      }: {
        request: Request
        route: string
        set: { status?: number | string; headers: Record<string, string> }
      }) {
        const header = request.headers.get('idempotency-key')
        if (header === null) return
        const mark = markOf(request.method, route)
        if (!(mark === true || (mark === undefined && request.method === 'POST'))) return
        // biome-ignore lint/complexity/noArguments: see `parsedBody`
        return claimKey(request, route, set, header, arguments[0])
      } as never)
      // Records what the answer was. It must return nothing, and not a promise: a `mapResponse` hook
      // that returns a value replaces the response. The store happens in `onAfterResponse`.
      .mapResponse({ as: 'global' }, (({
        request,
        set,
        responseValue,
      }: {
        request: Request
        set: { status?: number | string }
        responseValue: unknown
      }) => {
        const owned = claims.get(request)
        if (!owned) return
        const status = Number(set.status ?? 200)
        let json: string | undefined
        if (status >= 200 && status < 300 && !(responseValue instanceof Response)) {
          try {
            json = JSON.stringify(responseValue ?? null)
          } catch {
            json = undefined
          }
        }
        owned.outcome =
          json === undefined || json.length > MAX_STORED_BYTES ? 'release' : { status, json }
      }) as never)
      .onAfterResponse({ as: 'global' }, ({ request }) => {
        const owned = claims.get(request)
        if (!owned) return
        claims.delete(request)
        if (owned.outcome && owned.outcome !== 'release') {
          return remember(owned, owned.outcome.status, owned.outcome.json)
        }
        return release(owned)
      })
      .onError({ as: 'global' }, ({ request }) => {
        const owned = claims.get(request)
        if (!owned) return
        claims.delete(request)
        return release(owned)
      }) as unknown as App
  )
}
