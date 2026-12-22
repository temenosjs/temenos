import { ForbiddenException, UnauthorizedException } from 'temenos'
import type { BetterAuthInstance } from '../plugin'
import { type ApiCall, type AuthContext, pluginOf, type Row } from './context'
import { roleRules, rolesOf } from './describe'
import type { DashboardUser, UserDashboardOptions } from './options'

/** What the person at the dashboard may do. */
export interface Permissions {
  create: boolean
  update: boolean
  email: boolean
  phone: boolean
  role: boolean
  ban: boolean
  password: boolean
  impersonate: boolean
  delete: boolean
  sessions: boolean
  revoke: boolean
}

export interface Operator {
  id: string
  user: DashboardUser
  sessionId: string
  can: Permissions
}

export type Visit =
  | { state: 'signed-out' }
  | { state: 'denied' | 'impersonating'; user: DashboardUser }
  | { state: 'in'; operator: Operator }

/** The names of Better Auth's admin plugin for each permission (its access control decides). */
const STATEMENTS: Record<keyof Permissions, Record<string, string[]>> = {
  create: { user: ['create'] },
  update: { user: ['update'] },
  email: { user: ['update', 'set-email'] },
  phone: { user: ['update', 'set-phone'] },
  role: { user: ['set-role'] },
  ban: { user: ['ban'] },
  password: { user: ['set-password'] },
  impersonate: { user: ['impersonate'] },
  delete: { user: ['delete'] },
  sessions: { session: ['list'] },
  revoke: { session: ['revoke'] },
}

/** Whether the default rule lets this user in: an admin role, or an `adminUserIds` of the plugin. */
export function isAdmin(context: AuthContext, user: Row): boolean {
  const rules = roleRules(context)
  return (
    rules.adminUserIds.includes(String(user.id)) ||
    rolesOf(user).some((role) => rules.admin.includes(role))
  )
}

const READ_ONLY = new Set<keyof Permissions>(['sessions'])

async function permissionsOf(
  auth: BetterAuthInstance,
  context: AuthContext,
  user: DashboardUser,
  readOnly: boolean,
): Promise<Permissions | null> {
  const names = Object.keys(STATEMENTS) as (keyof Permissions)[]
  const can = {} as Permissions
  if (!pluginOf(context, 'admin')) {
    // these need columns and rules only the admin plugin has
    const missing = new Set<keyof Permissions>(['create', 'ban', 'password', 'impersonate'])
    for (const name of names) can[name] = !missing.has(name)
    can.role = roleRules(context).exists
  } else {
    const check = (auth.api as unknown as { userHasPermission: ApiCall }).userHasPermission
    const allowed = async (permissions: Record<string, string[]>) => {
      const answer = await check({
        body: {
          userId: user.id,
          ...(typeof user.role === 'string' && user.role && { role: user.role }),
          permissions,
        },
      })
      return (answer as { success: boolean }).success
    }
    if (!(await allowed({ user: ['list'] }))) return null
    for (const name of names) can[name] = await allowed(STATEMENTS[name])
  }
  if (readOnly) for (const name of names) if (!READ_ONLY.has(name)) can[name] = false
  return can
}

/** Who is asking, decided by their Better Auth session alone (never by an API key or a token). */
export async function visit(
  auth: BetterAuthInstance,
  context: AuthContext,
  options: UserDashboardOptions,
  headers: Headers,
): Promise<Visit> {
  const getSession = auth.api.getSession as (input: {
    headers: Headers
    query: { disableCookieCache: boolean }
  }) => Promise<{ user: unknown; session: unknown } | null>
  // from the database, not the cookie cache: a revoked admin is out at once
  const found = await getSession({ headers, query: { disableCookieCache: true } })
  if (!found) return { state: 'signed-out' }
  const user = found.user as DashboardUser
  const session = found.session as Row
  if (session.impersonatedBy) return { state: 'impersonating', user }
  const allowed = async (action: 'view' | 'change') => {
    if (!options.allow) return isAdmin(context, user)
    try {
      return (await options.allow({ user, action })) === true
    } catch {
      return false
    }
  }
  if (!(await allowed('view'))) return { state: 'denied', user }
  const can = await permissionsOf(auth, context, user, !(await allowed('change')))
  if (!can) return { state: 'denied', user }
  return { state: 'in', operator: { id: user.id, user, sessionId: String(session.id), can } }
}

/**
 * Only the dashboard's own page may call its API. The header cannot be sent by a cross-site form,
 * and the browser says when a page of another origin sends it, even one the app's CORS rules allow.
 */
export function requireOwnPage(request: Request): void {
  const site = request.headers.get('sec-fetch-site')
  if (request.headers.get('x-dashboard') !== '1' || (site !== null && site !== 'same-origin'))
    throw new ForbiddenException('This address answers only the dashboard page itself', {
      code: 'DASHBOARD_ONLY',
    })
}

export function requireOperator(who: Visit): Operator {
  if (who.state === 'signed-out') throw new UnauthorizedException('Sign in to continue')
  if (who.state !== 'in')
    throw new ForbiddenException('This account may not open the dashboard', {
      code: 'DASHBOARD_DENIED',
    })
  return who.operator
}

export function requirePermission(operator: Operator, permission: keyof Permissions): void {
  if (!operator.can[permission])
    throw new ForbiddenException('Your account may not do this', { code: 'NOT_PERMITTED' })
}
