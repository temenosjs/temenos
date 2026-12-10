import type { Elysia } from 'elysia'
import type { AuthUser } from '../context'

/**
 * A service contract: the small interface an app depends on and a provider plugin implements
 * (DESIGN §14). Contracts stay minimal; additions are optional methods.
 */
export interface Contract<Name extends string = string, Implementation = unknown> {
  readonly name: Name
  /** Contract version. A breaking change ships as a new version next to the old one. */
  readonly version: number
  /** Type-only: the shape a provider implements. */
  readonly '~implementation'?: Implementation
}

/** The implementation type of a contract. */
export type ImplementationOf<C extends Contract> = NonNullable<C['~implementation']>

const contract = <Implementation, const Name extends string>(
  name: Name,
): Contract<Name, Implementation> => ({
  name,
  version: 1,
})

export interface MailProvider {
  send(message: {
    to: string | readonly string[]
    subject: string
    html?: string
    text?: string
    template?: string
    props?: Record<string, unknown>
  }): Promise<{ id?: string } | undefined>
}

export interface SmsProvider {
  send(message: {
    to: string
    template: string
    variables?: Record<string, string>
  }): Promise<{ id?: string } | undefined>
}

export interface StorageProvider {
  put(
    file: Blob | Uint8Array,
    options?: { key?: string; folder?: string; private?: boolean; contentType?: string },
  ): Promise<{ key: string }>
  get(key: string): Promise<Blob | null>
  delete(key: string): Promise<void>
  signedUrl(key: string, options?: { expiresIn?: number }): Promise<string>
  presignUpload(
    key: string,
    options?: { expiresIn?: number; contentType?: string; maxSize?: number },
  ): Promise<{ url: string; fields?: Record<string, string> }>
}

export interface CacheProvider {
  get(key: string): Promise<unknown>
  /** `ttl` is in seconds. */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  delete(key: string): Promise<void>
}

export interface QueueProvider {
  add(
    job: string,
    payload: unknown,
    options?: { at?: Date; key?: string; delay?: number },
  ): Promise<void>
  process(job: string, handler: (payload: unknown) => Promise<void> | void): Promise<void>
  schedule(job: string, cron: string, options?: { timezone?: string }): Promise<void>
  cancel(key: string): Promise<void>
}

export interface ErrorTrackerProvider {
  capture(error: unknown, context?: Record<string, unknown>): void
}

export interface DatabaseProvider {
  /** The client the app uses (for example a Drizzle instance, wrapped with `database()` or not). */
  readonly client: object
  /**
   * Opens a transaction on `client` and calls `fn` with its handle; when `outer` (an open
   * transaction handle) is given, opens a savepoint inside it instead. Commits when `fn` resolves,
   * rolls back (to the savepoint) when it throws, and returns or rethrows `fn`'s result.
   * `transaction()` puts the handle into the request context, so providers do not.
   */
  transaction<T>(fn: (tx: unknown) => Promise<T>, outer?: unknown): Promise<T>
  ping(): Promise<void>
  migrate?(): Promise<void>
  /**
   * Tells whether `error` (anything a query threw) is a constraint violation, so the app answers
   * `409 DUPLICATE`, `409 REFERENCE_ERROR` or `400` instead of a 500. Return `undefined` for any
   * other error. Must not throw.
   */
  classify?(error: unknown): DatabaseViolation | undefined
}

/** A constraint violation, as a database provider's `classify` reports it. */
export interface DatabaseViolation {
  readonly kind: 'unique' | 'foreign-key' | 'not-null' | 'check'
  /** The constraint's name, when the database gives one (not for not-null). */
  readonly constraint?: string
  /** The fields involved: API property names when the provider knows them, else column names. */
  readonly fields?: readonly string[]
  /** Foreign key only: `true` when a row that others still reference was deleted or changed. */
  readonly referenced?: boolean
}

export interface AuthProvider {
  /** The session of this request, or `null` when nobody is logged in. */
  getSession(request: Request): Promise<{ user: AuthUser } | null> | { user: AuthUser } | null
  /** The roles of a user. Default: the user's `role` or `roles` field. */
  roles?(user: AuthUser): readonly string[]
  /** The provider's own routes (for example a login handler). */
  mount?(): Elysia
  /** `true` when the session lives in a cookie (turns on CSRF checks in Phase 3). */
  cookieBased?: boolean
}

export const Mail = contract<MailProvider, 'Mail'>('Mail')
export const Sms = contract<SmsProvider, 'Sms'>('Sms')
export const Storage = contract<StorageProvider, 'Storage'>('Storage')
export const Cache = contract<CacheProvider, 'Cache'>('Cache')
export const Queue = contract<QueueProvider, 'Queue'>('Queue')
export const ErrorTracker = contract<ErrorTrackerProvider, 'ErrorTracker'>('ErrorTracker')
export const Database = contract<DatabaseProvider, 'Database'>('Database')
export const Auth = contract<AuthProvider, 'Auth'>('Auth')
