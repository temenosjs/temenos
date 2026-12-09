import { AsyncLocalStorage } from 'node:async_hooks'
import { TemenosConfigError } from '../errors/config-error'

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

/** Everything that flows with one request (or one job run) without being passed around. */
export interface RequestContext {
  readonly requestId: string
  user: AuthUser | null
  tenantId: string | null
  /** The active database transaction handle, set by `transaction()`. */
  tx: unknown
  /** Events emitted inside a transaction, delivered after it commits. */
  outbox: unknown[]
}

export interface ContextInit {
  requestId: string
  user?: AuthUser | null
  tenantId?: string | null
}

const storage = new AsyncLocalStorage<RequestContext>()

function create(init: ContextInit): RequestContext {
  return {
    requestId: init.requestId,
    user: init.user ?? null,
    tenantId: init.tenantId ?? null,
    tx: null,
    outbox: [],
  }
}

/** Runs `fn` with a fresh context. Used for jobs, scripts and tests. */
export function runWithContext<T>(init: ContextInit, fn: () => T): T {
  return storage.run(create(init), fn)
}

/**
 * Starts a context for the rest of the current async execution. Used by the request hook so the
 * handler chain does not have to be wrapped.
 */
export function enterContext(init: ContextInit): RequestContext {
  const ctx = create(init)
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
        'Call it from a route handler or a job, or wrap the code in runWithContext() (scripts and tests).',
    )
  }
  return ctx
}

/**
 * Runs `fn` with some context fields replaced (for example `tx`). The user, tenant and outbox are
 * shared with the outer context; the outer values are untouched afterwards.
 */
export function withContextOverride<T>(patch: Partial<Pick<RequestContext, 'tx'>>, fn: () => T): T {
  const ctx = requireContext('withContextOverride()')
  return storage.run({ ...ctx, ...patch }, fn)
}

export function setUser(user: AuthUser | null): void {
  requireContext('setUser()').user = user
}

export function setTenant(tenantId: string | null): void {
  requireContext('setTenant()').tenantId = tenantId
}

/**
 * The logged-in user, or `null` when nobody is logged in or there is no request (public routes,
 * background code). Non-public route handlers get a non-null `user` in their context instead.
 */
export function currentUser(): AuthUser | null {
  return storage.getStore()?.user ?? null
}
