import { createHash, timingSafeEqual } from 'node:crypto'
import type { AuthUser } from 'temenos'

/** What `allow` is asked about. */
export interface JobsDashboardRequest {
  /** The incoming request. */
  request: Request
  /** The logged-in user, or `null`. */
  user: AuthUser | null
  /** `'view'`: opening the page or reading a list. `'change'`: retry, cancel, delete or run a cron. */
  action: 'view' | 'change'
}

/** Decides who may use the dashboard. Only `true` lets a request in. */
export type JobsDashboardAllow = (request: JobsDashboardRequest) => boolean | Promise<boolean>

/** The password `tmn add jobs-dashboard` writes for local use; refused in production. */
export const LOCAL_PASSWORD = 'local-only-password'
export const MIN_PASSWORD = 16

const digest = (text: string) => createHash('sha256').update(text).digest()

/** The password of an HTTP Basic `Authorization` header (any user name), or `undefined`. */
export function basicPassword(header: string | null): string | undefined {
  const encoded = /^basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '')?.[1]
  if (!encoded) return undefined
  const text = Buffer.from(encoded, 'base64').toString('utf8')
  const colon = text.indexOf(':')
  return colon === -1 ? undefined : text.slice(colon + 1)
}

/** Compared by digest, so neither the length nor a matching start shows in the time it takes. */
export const samePassword = (given: string, expected: string): boolean =>
  timingSafeEqual(digest(given), digest(expected))

/** Header every change carries. A page of another origin cannot send it without a CORS preflight. */
export const CHANGE_HEADER = 'x-jobs-dashboard'

/**
 * Whether a change comes from the dashboard's own page. The browser sends a remembered password (or
 * the login cookie) with any request to this address, so a page elsewhere must not be able to
 * make one.
 */
export function fromOwnPage(request: Request): boolean {
  if (request.headers.get(CHANGE_HEADER) !== '1') return false
  const site = request.headers.get('sec-fetch-site')
  return site === null || site === 'same-origin'
}
