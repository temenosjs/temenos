import type { TUnsafe } from '@sinclair/typebox'
import { Elysia, t } from 'elysia'
import type { RateLimitSetting } from '../app/config'
import { type AuthUser, currentUser } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { BadRequestException, ForbiddenException } from '../errors'
import { Auth } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'
import type { ChannelDefinition } from '../realtime'
import { type RouteGuard, runGuards } from '../routes/guard'
import { type Size, toBytes } from '../size'
import type { WebhookGuard, WebhookVerifier } from '../webhook'
import { releaseHook, routeRateLimitDetail } from './rate-limit'
import { setRequestTimeout } from './timeout'
import { webhookState } from './webhook-state'
import type { MessageLimitOptions } from './ws'

/** The role values apps allow: the `role` of their `AuthUser` when they declared one, else any string. */
export type RoleOf = AuthUser extends { role: infer R extends string } ? R : string

/** The `cache` route option. */
export interface CacheOptions {
  /** How long clients may reuse the response. */
  maxAge: Duration
  /** Request headers the response depends on, sent as `Vary`, for example `['accept-language']`. */
  vary?: string[]
}

/** What `errors` accepts: one `errors()` object or a list of them. */
export type ErrorsInput =
  | Record<string, { readonly status: number }>
  | readonly Record<string, { readonly status: number }>[]

/**
 * The roles of the logged-in user: the auth provider's `roles()` when it has one, else the user's
 * own `role` or `roles` field. A provider that keeps roles elsewhere (a join table, a claim) only
 * has to implement `roles()`.
 */
function rolesOf(user: AuthUser | null | undefined): string[] {
  if (!user) return []
  const registry = currentRegistry()
  const provider = registry ? getProvider(registry, Auth) : undefined
  if (provider?.roles) {
    return provider.roles(user).filter((role): role is string => typeof role === 'string')
  }
  const { role, roles } = user as { role?: unknown; roles?: unknown }
  if (Array.isArray(roles)) return roles.filter((r): r is string => typeof r === 'string')
  return typeof role === 'string' ? [role] : []
}

type Group = Record<string, { readonly status: number }>

type Flatten<Input> = Input extends readonly (infer G)[] ? G : Input

type Entries<G> = G extends Group
  ? { [Code in keyof G & string]: { status: G[Code]['status']; code: Code } }[keyof G & string]
  : never

/** The body of a documented error: the standard fields with the exact `code` literal(s). */
export interface ErrorBody<Code extends string = string> {
  statusCode: number
  error: string
  message: string
  code: Code
  requestId: string
  details?: unknown
}

/** `{ [status]: schema }` for the codes in an `errors()` object or list; the type Eden sees. */
export type ErrorResponses<Input> = [Input] extends [undefined]
  ? Record<never, never>
  : {
      [Status in Entries<Flatten<Input>>['status']]: TUnsafe<
        ErrorBody<Extract<Entries<Flatten<Input>>, { status: Status }>['code']>
      >
    }

/** A factory of `errors({...})` that names a database constraint. */
export type ConstraintFactory = ((message?: string, options?: { cause?: unknown }) => unknown) & {
  readonly constraint: string
}

/** Error schema → the `errors()` entries with a `constraint` it documents. */
const constraintsOf = new WeakMap<object, ConstraintFactory[]>()

/** The `errors()` entries with a `constraint` behind a response schema built by `errorResponses`. */
export function constraintFactories(schema: unknown): readonly ConstraintFactory[] {
  return (typeof schema === 'object' && schema && constraintsOf.get(schema)) || []
}

/** Builds `{ status: schema }` for documented errors (typed responses and OpenAPI). */
export function errorResponses<const Input extends ErrorsInput | undefined>(
  input: Input,
): ErrorResponses<Input> {
  const result: Record<number, unknown> = {}
  if (!input) return result as never
  const byStatus = new Map<number, Set<string>>()
  const constrained = new Map<number, ConstraintFactory[]>()
  for (const group of Array.isArray(input) ? input : [input]) {
    for (const [code, factory] of Object.entries(group as Record<string, { status: number }>)) {
      const codes = byStatus.get(factory.status) ?? new Set<string>()
      codes.add(code)
      byStatus.set(factory.status, codes)
      const { constraint } = factory as { constraint?: unknown }
      const callable: unknown = factory
      if (typeof callable === 'function' && typeof constraint === 'string') {
        const list = constrained.get(factory.status) ?? []
        list.push(callable as ConstraintFactory)
        constrained.set(factory.status, list)
      }
    }
  }
  for (const [status, codes] of byStatus) {
    const literals = [...codes].map((code) => t.Literal(code))
    result[status] = t.Object({
      statusCode: t.Literal(status),
      error: t.String(),
      message: t.String(),
      code: literals.length === 1 ? (literals[0] as never) : t.Union(literals),
      requestId: t.String(),
      details: t.Optional(t.Unknown()),
    }) as never
    const factories = constrained.get(status)
    if (factories) constraintsOf.set(result[status] as object, factories)
  }
  return result as never
}

function etagOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return `W/"${Bun.hash(value).toString(36)}"`
  if (
    typeof value === 'object' &&
    (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
  ) {
    return `W/"${Bun.hash(JSON.stringify(value)).toString(36)}"`
  }
  return undefined
}

/**
 * The Temenos JS route options: `public`, `role`, `errors`, `timeout`, `cache`. Installed by `routes()`.
 * Login-by-default is enforced separately (see `auth.ts`), because a guard-level macro cannot be
 * cancelled by a route-level `public` (ADR-002).
 */
export const macros = new Elysia({ name: 'temenos:macros' }).macro({
  /** No login required. `user` is `undefined` in the handler; use `currentUser()` for the optional user. */
  public: {
    resolve: () => ({ user: undefined as never }),
    detail: { security: [] },
  },
  /** Only users with one of these roles; 403 otherwise. */
  role: (allowed: RoleOf | readonly RoleOf[]) => ({
    detail: { 'x-roles': Array.isArray(allowed) ? allowed : [allowed] } as never,
    // transform, not beforeHandle: it runs before body validation, so a user without the role gets
    // 403 and never learns what the route validates
    transform: () => {
      const wanted = Array.isArray(allowed) ? allowed : [allowed]
      const has = rolesOf(currentUser())
      if (!wanted.some((role) => has.includes(role as string))) throw new ForbiddenException()
    },
  }),
  /**
   * Checks that run before the request is validated, after the login and `role` checks: throw to
   * refuse. A stranger to an organization gets the guard's answer (`404`), not a `400` that says
   * what the route validates.
   */
  guard: (guards: RouteGuard | readonly RouteGuard[]) => ({
    transform: (({ request, params }: { request: Request; params?: Record<string, string> }) =>
      runGuards(guards, request, params)) as never,
  }),
  /**
   * Extra documented errors for this route: one `errors()` object or a list.
   *
   * The `seed?: undefined` is load-bearing and never set at run time. Elysia accepts `response`
   * from a macro at run time (ADR-004) but does not declare it on `MacroProperty`, whose members
   * are all optional — so a bare `{ response }` shares no property with it and TypeScript's
   * weak-type rule rejects it, which breaks the emitted `.d.ts` for anyone with
   * `skipLibCheck: false` (ADR-034). `seed` is the one harmless member to overlap on: it is
   * Elysia's own deduplication hint. Intersecting with the whole `MacroProperty` would work too,
   * but it widens the route options enough that an unknown one stops being a type error.
   */
  errors: <const Input extends ErrorsInput>(
    input: Input,
  ): { response: ErrorResponses<Input>; seed?: undefined } => ({ response: errorResponses(input) }),
  /**
   * The largest request body this route accepts, replacing the app's `bodyLimit`: bytes or `'20mb'`.
   * Recorded in `detail['x-body-limit']` (bytes) for `body-limit.ts` and OpenAPI.
   */
  bodyLimit: (size: Size) => ({
    detail: { 'x-body-limit': toBytes(size, 'the route bodyLimit') } as never,
  }),
  /**
   * Request budget for this route, replacing the app's default for it: `{ max, per, by?,
   * algorithm? }`, a list of budgets that all apply, or `false` to exempt it. Recorded in
   * `detail['x-rate-limit']` for `rate-limit.ts` (and OpenAPI).
   */
  rateLimit: (option: false | RateLimitSetting) => {
    const detail = { 'x-rate-limit': routeRateLimitDetail(option) } as never
    const capped = Array.isArray(option)
      ? option.some((o) => 'concurrent' in o)
      : option !== false && 'concurrent' in option
    // a cap on requests in flight gives its places back when the response is sent
    return capped ? { detail, afterResponse: releaseHook } : { detail }
  },
  /**
   * Honour the `Idempotency-Key` header on this route: `true` for a route other than POST, `false`
   * to opt a POST out (a POST honours it by default). Recorded in `detail['x-idempotent']`.
   */
  idempotent: (enabled: boolean) => ({
    detail: { 'x-idempotent': enabled } as never,
  }),
  /**
   * A webhook route: the request must carry a valid signature from the provider (`verifyWebhook`).
   * Implies no login and no CSRF check., and types `user` as `never`, like a route-level `public` (ADR-045). The signature is verified in `parse`, where the raw bytes are
   * still available, and again in `transform` in case `parse` never ran (no content type): the
   * route fails closed. A response of 400 or more after the signature passed releases the delivery,
   * so the provider's retry is not mistaken for a replay.
   */
  webhook: (guard: WebhookGuard) => {
    const verifier = guard as WebhookVerifier
    return {
      resolve: () => ({ user: undefined as never }),
      detail: { security: [], 'x-csrf': false, 'x-webhook': guard.provider } as never,
      // the hooks are typed `never`: Elysia would otherwise fold their parameter and return types
      // into the route's `body` and `user`
      parse: (async ({ request }: { request: Request }) => {
        const bytes = new Uint8Array(await request.arrayBuffer())
        try {
          const shared = webhookState.shared()
          webhookState.verified.set(request, {
            key: await verifier.check(request.headers, bytes, shared),
            release: (key) => verifier.release(key, shared),
          })
        } catch (error) {
          // Elysia turns anything thrown from `parse` into a generic 400: keep the real 401 for `transform`
          webhookState.rejected.set(request, error)
          return ''
        }
        const text = new TextDecoder().decode(bytes)
        if (!/json/i.test(request.headers.get('content-type') ?? '')) return text
        try {
          return JSON.parse(text)
        } catch {
          throw new BadRequestException('The body is not valid JSON')
        }
      }) as never,
      transform: (async ({ request }: { request: Request }) => {
        if (webhookState.rejected.has(request)) throw webhookState.rejected.get(request)
        if (webhookState.verified.has(request)) return
        // parse did not run (no body or no content type): nothing has read the body yet
        const bytes = new Uint8Array(await request.arrayBuffer())
        const shared = webhookState.shared()
        webhookState.verified.set(request, {
          key: await verifier.check(request.headers, bytes, shared),
          release: (key) => verifier.release(key, shared),
        })
      }) as never,
      // a handler that returned an error status without throwing; thrown errors are released by the
      // app's error handler, which runs before the response is sent
      afterResponse: (({ request, set }: { request: Request; set: { status?: unknown } }) => {
        if (typeof set.status === 'number' && set.status >= 400) webhookState.release(request)
      }) as never,
    }
  },
  /**
   * `csrf: false` skips the CSRF origin check on this route, for server-to-server callers such as
   * a webhook that carries a cookie. Marked in the route's `detail`, read by `security.ts`.
   */
  csrf: (enabled: false) => ({
    detail: { 'x-csrf': enabled } as never,
  }),
  /**
   * WebSocket routes only: realtime channels whose messages this socket receives (filtered by
   * user and tenant like a stream), as `{ event, id, data }` frames. Read by `ws.ts`; recorded in
   * `detail['x-channels']`.
   */
  channels: (list: readonly ChannelDefinition[]) => ({
    detail: { 'x-channels': list.map((channel) => channel.name) } as never,
  }),
  /**
   * WebSocket routes only: keep who is connected to each room the socket joins
   * (`realtime.join`). The room's sockets hear `presence` frames when a user comes online or goes
   * offline, and `realtime.online(room)` lists them. Read by `ws.ts`; recorded in `detail['x-presence']`.
   */
  presence: (enabled: boolean) => ({
    detail: { 'x-presence': enabled } as never,
  }),
  /**
   * WebSocket routes only: how many messages one socket may send, `{ max, per }`, or `false`.
   * Default 100 per 10 seconds; over it the socket gets a `RATE_LIMITED` error and is closed (1008).
   */
  messageLimit: (option: false | MessageLimitOptions) => ({
    detail: { 'x-message-limit': option } as never,
  }),
  /** 408 when the route runs longer than this. Default 30 seconds. */
  timeout: (limit: Duration) => {
    const ms = toMilliseconds(limit, 'route timeout')
    return { beforeHandle: ({ request }) => void setRequestTimeout(request, ms) }
  },
  /** HTTP caching: `Cache-Control`, `Vary` and an `ETag` with `304` on a matching `If-None-Match`. */
  cache: (options: CacheOptions) => {
    const maxAge = Math.floor(toMilliseconds(options.maxAge, 'cache maxAge') / 1000)
    const vary = options.vary?.join(', ')
    return {
      mapResponse: ({ request, set, responseValue }) => {
        if (
          (request.method !== 'GET' && request.method !== 'HEAD') ||
          (set.status !== undefined && set.status !== 200)
        )
          return
        set.headers['cache-control'] = `${currentUser() ? 'private' : 'public'}, max-age=${maxAge}`
        if (vary) set.headers.vary = vary
        const etag = etagOf(responseValue)
        if (!etag) return
        set.headers.etag = etag
        if (
          request.headers
            .get('if-none-match')
            ?.split(',')
            .some((tag) => tag.trim() === etag)
        ) {
          return new Response(null, { status: 304, headers: set.headers as Record<string, string> })
        }
      },
    }
  },
})
