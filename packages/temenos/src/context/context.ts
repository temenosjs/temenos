import { AsyncLocalStorage } from 'node:async_hooks'
import { TemenosConfigError } from '../errors/config-error'
import { assertTenantId } from '../tenant/validate'

/**
 * The logged-in user. Apps extend it in their own code:
 *
 * ```ts
 * declare module 'temenos' {
 *   interface AuthUser {
 *     role: 'admin' | 'member'
 *   }
 * }
 * ```
 */
export interface AuthUser {
  id: string
}

/** An event emitted but not yet delivered. */
export interface PendingEvent {
  readonly id: string
  readonly name: string
  readonly payload: unknown
  readonly requestId: string | null
  readonly userId: string | null
  /** The tenant it was emitted in: its listeners run in that tenant (ADR-130). */
  readonly tenantId?: string | null
}

/** Everything that flows with one request (or one job run) without being passed around. */
export interface RequestContext {
  readonly requestId: string
  user: AuthUser | null
  tenantId: string | null
  /** The active database transaction handle, set by `transaction()`. */
  tx: unknown
  /**
   * Events emitted inside the open `transaction()`, delivered after it commits; `null` outside one.
   * Each outermost transaction has its own list, so concurrent transactions never mix events.
   */
  outbox: PendingEvent[] | null
  /**
   * Work to run once the open `transaction()` has committed (dropped if it rolls back); `null`
   * outside one. Same scoping as `outbox`.
   */
  commit: Array<() => unknown> | null
  /** Set when the app has `createApp({ i18n })`: turns an error's message into the request's language. */
  i18n?: import('../i18n').RequestI18n | undefined
}

export interface ContextInit {
  requestId: string
  user?: AuthUser | null
  tenantId?: string | null
}

const storage = new AsyncLocalStorage<RequestContext>()

/** How to find the client address of a request; read on first use. */
interface ClientAddress {
  read: () => string | null
  ip?: string | null
}

/** The context a request or job starts with, and what the framework notes about that work. */
class OwnContext implements RequestContext {
  readonly requestId: string
  user: AuthUser | null
  tenantId: string | null
  tx: unknown = null
  outbox: PendingEvent[] | null = null
  commit: Array<() => unknown> | null = null
  i18n: RequestContext['i18n'] = undefined
  /** It has written to the database (or may have). */
  wrote = false
  /** The timeout already answered it: its work must not commit. */
  cancelled = false
  address: ClientAddress | undefined = undefined
  /** The HTTP request this is the context of: its signal tells when the client has hung up. */
  request: { readonly signal: AbortSignal } | undefined = undefined

  constructor(init: ContextInit) {
    this.requestId = init.requestId
    this.user = init.user ?? null
    this.tenantId = init.tenantId ?? null
  }
}

/** The fields `withContextOverride` can replace. */
type Overrides = Partial<Pick<RequestContext, 'tx' | 'outbox' | 'commit' | 'tenantId'>>

/**
 * A context with some fields replaced; every other one is read from (and written to) the context it
 * was made in. A class with getters, not an object that inherits from the outer context: the engine
 * makes a hidden class for every object used as a prototype, which cost each transaction several
 * microseconds and slowed every later read of a context (ADR-199).
 */
class DerivedContext implements RequestContext {
  readonly outer: RequestContext
  readonly root: RequestContext
  readonly patch: Overrides

  constructor(outer: RequestContext, patch: Overrides) {
    this.outer = outer
    this.root = rootContext(outer)
    this.patch = patch
  }
  get requestId(): string {
    return this.root.requestId
  }
  get user(): AuthUser | null {
    return this.root.user
  }
  set user(user) {
    this.root.user = user
  }
  get i18n(): RequestContext['i18n'] {
    return this.root.i18n
  }
  get tenantId(): string | null {
    const { tenantId } = this.patch
    return tenantId === undefined ? this.outer.tenantId : tenantId
  }
  set tenantId(value) {
    this.patch.tenantId = value
  }
  get tx(): unknown {
    const { tx } = this.patch
    return tx === undefined ? this.outer.tx : tx
  }
  set tx(value) {
    this.patch.tx = value
  }
  get outbox(): PendingEvent[] | null {
    const { outbox } = this.patch
    return outbox === undefined ? this.outer.outbox : outbox
  }
  set outbox(value) {
    this.patch.outbox = value
  }
  get commit(): Array<() => unknown> | null {
    const { commit } = this.patch
    return commit === undefined ? this.outer.commit : commit
  }
  set commit(value) {
    this.patch.commit = value
  }
}

/** Runs `fn` with a fresh context. Used for jobs, scripts and tests. */
export function runWithContext<T>(init: ContextInit, fn: () => T): T {
  return storage.run(new OwnContext(init), fn)
}

/** Runs `fn` in a context that exists already: code that answers for a request from outside its chain. */
export function inContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn)
}

/**
 * Starts a context for the rest of the current async execution. Used by the request hook so the
 * handler chain does not have to be wrapped.
 */
export function enterContext(init: ContextInit): RequestContext {
  const ctx = new OwnContext(init)
  storage.enterWith(ctx)
  return ctx
}

/** The current context, or `undefined` outside a request or job run. */
export function getContext(): RequestContext | undefined {
  return storage.getStore()
}

/** The current context, or a `TemenosConfigError` that names the feature that needed it. */
export function requireContext(feature: string): RequestContext {
  const ctx = storage.getStore()
  if (!ctx) {
    throw new TemenosConfigError(
      `${feature} was called outside a request or job run, so there is no request context. ` +
        'Call it from a route handler or a job, or wrap the code in runWithContext(app, fn) (scripts and tests).',
    )
  }
  return ctx
}

/**
 * The context the request or job started with, also when called inside `withContextOverride`
 * (a transaction). Things bound to a request (its app, its logger) are keyed by this object.
 */
export function rootContext(ctx: RequestContext): RequestContext {
  return ctx instanceof DerivedContext ? ctx.root : ctx
}

const own = (ctx: RequestContext) => rootContext(ctx) as OwnContext

/** Notes that this request or job wrote to the database, so its later reads must see that write. */
export function markWrite(): void {
  const ctx = storage.getStore()
  if (ctx) own(ctx).wrote = true
}

/** Notes that the request was answered with 408, so a transaction of it rolls back instead of committing. */
export function cancelRequest(ctx: RequestContext): void {
  own(ctx).cancelled = true
}

/** `true` once the timeout answered this request (its handler may still be running). */
export function isCancelled(ctx = storage.getStore()): boolean {
  return ctx ? own(ctx).cancelled === true : false
}

/** Notes the HTTP request a context belongs to, so `clientGone()` can ask its signal. */
export function noteRequest(ctx: RequestContext, request: { readonly signal: AbortSignal }): void {
  own(ctx).request = request
}

/**
 * `true` when this is the context of an HTTP request whose client has closed the connection. Read
 * from the request's signal when asked: nothing listens while the request runs.
 */
export function clientGone(ctx = storage.getStore()): boolean {
  return ctx ? own(ctx).request?.signal.aborted === true : false
}

/** `true` once `markWrite()` ran in this request or job. */
export function hasWritten(): boolean {
  const ctx = storage.getStore()
  return ctx ? own(ctx).wrote === true : false
}

/**
 * Runs `fn` with some context fields replaced (for example `tx`). Everything else (request id,
 * user, tenant, the app the request belongs to) stays shared with the outer context, so a
 * change to the user inside is seen outside too; the replaced fields are untouched afterwards.
 */
export function withContextOverride<T>(patch: Overrides, fn: () => T): T {
  return storage.run(new DerivedContext(requireContext('withContextOverride()'), patch), fn)
}

export function setUser(user: AuthUser | null): void {
  rootContext(requireContext('setUser()')).user = user
}

/** The tenant of this request or job, or `null` when it has none. */
export function currentTenant(): string | null {
  return storage.getStore()?.tenantId ?? null
}

/**
 * Runs `fn` as `tenantId`'s: `currentTenant()` answers it inside, then goes back. For jobs, scripts and
 * tests; a request gets its tenant from `createApp({ tenant })`. Needs a request or job run (or
 * `runWithContext`).
 */
export function withTenant<T>(tenantId: string, fn: () => T): T {
  return withContextOverride({ tenantId: assertTenantId(tenantId) }, fn)
}

export function setTenant(tenantId: string | null): void {
  rootContext(requireContext('setTenant()')).tenantId = tenantId
}

/**
 * The logged-in user, or `null` when nobody is logged in or there is no request (public routes,
 * background code). Non-public route handlers get a non-null `user` in their context instead.
 */
export function currentUser(): AuthUser | null {
  return storage.getStore()?.user ?? null
}

/**
 * Runs `fn` after the enclosing `transaction()` commits (and never if it rolls back). Returns
 * `false` without registering when there is no open transaction, so the caller can run it now.
 */
export function onCommit(fn: () => unknown): boolean {
  const scope = getContext()?.commit
  if (!scope) return false
  scope.push(fn)
  return true
}

/** What `currentRequest()` answers. */
export interface CurrentRequest {
  /**
   * The request id: the one sent in `x-request-id` (when it is a safe id) or a generated one. It is
   * on every log line of the request and in the `requestId` of its error bodies. A job or listener
   * has an id of its own.
   */
  readonly id: string
  /**
   * The client's address, following `createApp({ security: { trustProxy } })` as the rate limit
   * does. `null` in a job, a listener, a script and an in-process test request, which have no client.
   */
  readonly ip: string | null
}

/** Notes how to read the client address of the request whose context this is. */
export function noteClientAddress(ctx: RequestContext, read: () => string | null): void {
  own(ctx).address = { read }
}

/**
 * The current request's id and client address, or `null` outside a request or job run. For audit
 * logs and anything else that records who asked.
 *
 * @example
 * import { currentRequest, currentUser } from 'temenos'
 *
 * const request = currentRequest()
 * await auditLog.insert({ action: 'loan.created', userId: currentUser()?.id, requestId: request?.id, ip: request?.ip })
 */
export function currentRequest(): CurrentRequest | null {
  const ctx = storage.getStore()
  if (!ctx) return null
  const { address } = own(ctx)
  if (address && !('ip' in address)) address.ip = address.read()
  return { id: ctx.requestId, ip: address?.ip ?? null }
}

/** What `currentEvent()` answers. */
export interface CurrentEvent {
  /**
   * The id of this one `emit`: the same when the listener is retried, runs again after a crash, or
   * runs on another instance. Store it with what the listener writes to do the work once.
   */
  readonly id: string
}

/** The event a listener is handling, by the listener's own context. */
const events = new WeakMap<RequestContext, CurrentEvent>()

/** Notes which event the work in this context handles. */
export function noteEvent(ctx: RequestContext, event: CurrentEvent): void {
  events.set(rootContext(ctx), { id: event.id })
}

/**
 * The event the current listener (`on`) is handling, or `null` anywhere else. Delivery is at least
 * once, so a listener can run twice for one event; its `id` tells the second run from a new event.
 *
 * @example
 * import { currentEvent, on } from 'temenos'
 *
 * export const loanListeners = on(LoanCreated, async function chargeDeposit({ loanId }) {
 *   await deposits.charge(loanId, { idempotencyKey: currentEvent()?.id })
 * })
 */
export function currentEvent(): CurrentEvent | null {
  const ctx = storage.getStore()
  return (ctx && events.get(rootContext(ctx))) ?? null
}
