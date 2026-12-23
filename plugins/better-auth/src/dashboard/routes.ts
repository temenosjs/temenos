import type { Elysia } from 'elysia'
import { type Logger, NotFoundException, routes, t } from 'temenos'
import { endConnections } from '../connections'
import type { BetterAuthInstance } from '../plugin'
import {
  type Operator,
  type Permissions,
  requireOperator,
  requireOwnPage,
  requirePermission,
  requireRank,
  visit,
} from './access'
import { asset, page } from './assets'
import { recordChange, recordEvent } from './audit'
import { type AuthContext, pluginOf, type Row } from './context'
import { authRules, roleRules, signInMethods, userFields } from './describe'
import type { DashboardUser, UserDashboardOptions } from './options'
import * as store from './store'

export interface DashboardSettings {
  auth: BetterAuthInstance
  /** Where Better Auth's own routes are served. */
  authPrefix: string
  options: UserDashboardOptions
  logger: () => Logger | undefined
}

export const DEFAULT_PREFIX = '/admin/users'

export const contextOf = (auth: BetterAuthInstance) =>
  (auth as unknown as { $context: Promise<AuthContext> }).$context

const answer = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } })

const OVERVIEW_MS = 30_000

/** Search, filters and order of the user list, from the address. */
function userQuery(params: URLSearchParams) {
  const filters: Record<string, string> = {}
  for (const [name, value] of params) if (name.startsWith('is.')) filters[name.slice(3)] = value
  return {
    search: (params.get('search') ?? '').slice(0, 200),
    sort: params.get('sort') ?? 'createdAt',
    direction: params.get('direction') === 'asc' ? ('asc' as const) : ('desc' as const),
    filters,
  }
}

/** The dashboard's page, its files and its API. Every API route checks the visitor by itself. */
export function dashboardRoutes({ auth, authPrefix, options, logger }: DashboardSettings) {
  const prefix = (options.prefix ?? DEFAULT_PREFIX).replace(/\/+$/, '')
  const hide = { detail: { hide: true } }
  const id = t.Object({ id: t.String() })

  /**
   * The checked visitor, or a `401`/`403`. `changes` names the user a route is about to change:
   * every such route gives it, so the rank rule (`requireRank`) holds for all of them.
   */
  const enter = async (request: Request, permission?: keyof Permissions, changes?: string) => {
    requireOwnPage(request)
    const context = await contextOf(auth)
    const operator = requireOperator(await visit(auth, context, options, request.headers))
    if (permission) requirePermission(operator, permission)
    if (changes !== undefined) await requireRank(auth, context, operator, changes)
    return { context, operator, headers: request.headers }
  }

  /** One line in the app's log for each change: who did what to whom. */
  const record = (operator: Operator, action: string, userId?: string) =>
    logger()?.info('user dashboard action', {
      action,
      ...(userId && { userId }),
      adminId: operator.id,
    })

  const userData = (user: Row) =>
    Object.fromEntries(
      Object.entries(options.userData ?? {}).map(([label, load]) => [
        label,
        async () => [...(await load(user as DashboardUser))],
      ]),
    )

  let cached: { until: number; offset: number; value: Promise<unknown> } | undefined

  const app = routes(prefix as '/admin/users', { public: true })
    .get('/', () => page({ prefix, title: options.title ?? 'Users' }), hide)
    .get(
      '/assets/:file',
      ({ params, request }) => asset(params.file, request.headers.get('accept-encoding')),
      {
        ...hide,
        params: t.Object({ file: t.String() }),
      },
    )
    .get(
      '/api/session',
      async ({ request }) => {
        requireOwnPage(request)
        const context = await contextOf(auth)
        const who = await visit(auth, context, options, request.headers)
        const base = {
          state: who.state,
          title: options.title ?? context.appName,
          authPrefix,
          appUrl: options.appUrl ?? '/',
          // how to make an administrator: said only while developing
          development: process.env.NODE_ENV !== 'production',
          signIn: signInMethods(context),
        }
        if (who.state === 'signed-out') return answer(base)
        if (who.state !== 'in')
          return answer({ ...base, me: { name: who.user.name, email: who.user.email } })
        const rules = roleRules(context)
        const { operator } = who
        return answer({
          ...base,
          me: { id: operator.id, name: operator.user.name, email: operator.user.email },
          sessionId: operator.sessionId,
          can: operator.can,
          fields: userFields(context),
          roles: {
            exists: rules.exists,
            known: rules.known,
            suggested: rules.suggested,
            several: !!pluginOf(context, 'admin'),
          },
          has: {
            admin: pluginOf(context, 'admin') !== undefined,
            organizations: context.tables.organization !== undefined,
            twoFactor: context.tables.twoFactor !== undefined,
            resetMail: Boolean(context.options.emailAndPassword?.sendResetPassword),
            verificationMail: Boolean(context.options.emailVerification?.sendVerificationEmail),
          },
          minPasswordLength: context.options.emailAndPassword?.minPasswordLength ?? 8,
          plugins: (context.options.plugins ?? []).map((plugin) => plugin.id),
          rules: authRules(context),
          userData: Object.keys(options.userData ?? {}),
        })
      },
      hide,
    )
    .get(
      '/api/overview',
      async ({ request, query }) => {
        const { context } = await enter(request)
        const offset = Math.max(-840, Math.min(840, query.offset ?? 0))
        const now = Date.now()
        // thirty counts: worth sharing between the people looking at it
        if (!cached || cached.until < now || cached.offset !== offset) {
          const value = store.overview(context, offset)
          cached = { until: now + OVERVIEW_MS, offset, value }
          value.catch(() => {
            cached = undefined
          })
        }
        return answer(await cached.value)
      },
      { ...hide, query: t.Object({ offset: t.Optional(t.Numeric()) }) },
    )
    .get(
      '/api/users',
      async ({ request }) => {
        const { context } = await enter(request)
        const params = new URL(request.url).searchParams
        const whole = (name: string) => Math.floor(Number(params.get(name)))
        return answer(
          await store.listUsers(context, {
            ...userQuery(params),
            page: Math.max(1, whole('page') || 1),
            size: Math.min(100, Math.max(1, whole('pageSize') || store.PAGE_SIZE)),
          }),
        )
      },
      hide,
    )
    .get(
      '/api/users.csv',
      async ({ request }) => {
        const { context, operator } = await enter(request)
        const csv = await store.usersCsv(context, userQuery(new URL(request.url).searchParams))
        await recordEvent({ action: 'user.list_exported', operatorId: operator.id })
        record(operator, 'export list')
        return new Response(csv, {
          headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' },
        })
      },
      hide,
    )
    .post(
      '/api/users',
      async ({ request, body }) => {
        const { context, operator, headers } = await enter(request, 'create')
        const created = await recordChange(
          context,
          { action: 'user.created', operatorId: operator.id },
          () => store.createUser(auth, context, operator, body, headers),
        )
        record(operator, 'create', created)
        return answer({ id: created }, 201)
      },
      {
        ...hide,
        body: t.Object({
          email: t.String(),
          name: t.String({ minLength: 1 }),
          password: t.Optional(t.String()),
          role: t.Optional(t.Array(t.String())),
          data: t.Optional(t.Record(t.String(), t.Unknown())),
        }),
      },
    )
    .get(
      '/api/users/:id',
      async ({ request, params }) => {
        const { context, operator } = await enter(request)
        return answer(await store.userDetail(context, operator, params.id))
      },
      { ...hide, params: id },
    )
    .patch(
      '/api/users/:id',
      async ({ request, params, body }) => {
        const { context, operator, headers } = await enter(request, undefined, params.id)
        await recordChange(
          context,
          { action: 'user.updated', operatorId: operator.id, userId: params.id },
          () => store.updateUser(auth, context, operator, params.id, body as Row, headers),
        )
        record(operator, 'update', params.id)
        return answer({ ok: true })
      },
      { ...hide, params: id, body: t.Record(t.String(), t.Unknown()) },
    )
    .delete(
      '/api/users/:id',
      async ({ request, params }) => {
        const { context, operator, headers } = await enter(request, 'delete', params.id)
        await recordChange(
          context,
          { action: 'user.deleted', operatorId: operator.id, userId: params.id },
          () => store.removeUser(auth, context, operator, params.id, headers),
        )
        await endConnections(params.id)
        record(operator, 'delete', params.id)
        return answer({ ok: true })
      },
      { ...hide, params: id },
    )
    .get(
      '/api/users/:id/export',
      async ({ request, params }) => {
        const { context, operator } = await enter(request)
        const user = await store.findUser(context, params.id)
        const document = await store.exportUser(context, operator, params.id, userData(user))
        await recordEvent({
          action: 'user.exported',
          operatorId: operator.id,
          userId: params.id,
        })
        record(operator, 'export', params.id)
        return answer(document)
      },
      { ...hide, params: id },
    )
    .get(
      '/api/users/:id/data/:key',
      async ({ request, params }) => {
        const { context } = await enter(request)
        return answer(await store.sectionRows(context, params.key, params.id))
      },
      { ...hide, params: t.Object({ id: t.String(), key: t.String() }) },
    )
    .get(
      '/api/users/:id/app/:label',
      async ({ request, params }) => {
        const { context } = await enter(request)
        const loaders = userData(await store.findUser(context, params.id))
        const load = Object.hasOwn(loaders, params.label) ? loaders[params.label] : undefined
        if (!load) throw new NotFoundException('There is no such data')
        return answer({ rows: (await load()).slice(0, 100) })
      },
      { ...hide, params: t.Object({ id: t.String(), label: t.String() }) },
    )
    .delete(
      '/api/users/:id/:kind/:row',
      async ({ request, params }) => {
        const { id: userId, kind, row } = params
        const { context, operator } = await enter(
          request,
          kind === 'sessions' ? 'revoke' : 'update',
          userId,
        )
        const meta: Record<string, unknown> = {}
        await recordChange(
          context,
          {
            action:
              (Object.hasOwn(REMOVED, kind) ? REMOVED[kind] : undefined) ?? 'user.data_removed',
            operatorId: operator.id,
            userId,
            meta,
          },
          async () => {
            if (kind === 'sessions') await store.revokeSession(context, userId, row)
            else if (kind === 'accounts')
              meta.provider = await store.unlinkAccount(context, userId, row)
            else {
              await store.removeRow(context, kind, userId, row)
              meta.kind = kind
            }
          },
        )
        if (kind === 'sessions') await endConnections(userId)
        record(operator, `remove ${kind}`, userId)
        return answer({ ok: true })
      },
      { ...hide, params: t.Object({ id: t.String(), kind: t.String(), row: t.String() }) },
    )
    .post(
      '/api/users/:id/actions/:action',
      async ({ request, params, body }) => {
        const known = Object.hasOwn(ACTIONS, params.action) ? ACTIONS[params.action] : undefined
        if (!known) throw new NotFoundException('There is no such action')
        const [permission, action] = known
        const { context, operator, headers } = await enter(request, permission, params.id)
        const userId = params.id
        const input = (body ?? {}) as {
          roles?: string[]
          reason?: string
          seconds?: number
          password?: string
        }
        const api = (name: string, fields: Row = {}) =>
          store.callApi(auth, name, { body: { userId, ...fields }, headers })
        const work = async () => {
          switch (params.action) {
            case 'role':
              await store.setRoles(auth, context, operator, userId, input.roles ?? [], headers)
              break
            case 'ban':
              await api('banUser', {
                ...(input.reason && { banReason: input.reason }),
                ...(input.seconds && { banExpiresIn: input.seconds }),
              })
              break
            case 'unban':
              await api('unbanUser')
              break
            case 'password':
              await api('setUserPassword', { newPassword: input.password ?? '' })
              // whoever knew the old password is signed out with it
              if (userId !== operator.id) await context.internalAdapter.deleteUserSessions(userId)
              break
            case 'sign-out':
              await context.internalAdapter.deleteUserSessions(userId)
              break
            case 'reset-two-factor':
              await store.resetTwoFactor(context, userId)
              break
          }
        }
        if (params.action === 'reset-mail' || params.action === 'verification-mail') {
          const { email } = (await store.findUser(context, userId)) as { email: string }
          await store.callApi(
            auth,
            params.action === 'reset-mail' ? 'requestPasswordReset' : 'sendVerificationEmail',
            {
              body: {
                email,
                // without an address to go to, the link in the mail ends on an error page
                ...(params.action === 'reset-mail' && { redirectTo: `${prefix}?reset` }),
              },
            },
          )
          // a mail cannot be taken back, so there is no transaction to keep open while it is sent
          await recordEvent({ action, operatorId: operator.id, userId })
        } else await recordChange(context, { action, operatorId: operator.id, userId }, work)
        // the user's open sockets and streams were opened with the login this changed
        if (ENDS_CONNECTIONS.has(params.action)) await endConnections(userId)
        record(operator, params.action, userId)
        return answer({ ok: true })
      },
      {
        ...hide,
        params: t.Object({ id: t.String(), action: t.String() }),
        body: t.Optional(
          t.Object({
            roles: t.Optional(t.Array(t.String())),
            reason: t.Optional(t.String({ maxLength: 500 })),
            seconds: t.Optional(t.Integer({ minimum: 60 })),
            password: t.Optional(t.String()),
          }),
        ),
      },
    )
    .get(
      '/api/organizations',
      async ({ request, query }) => {
        const { context } = await enter(request)
        return answer(
          await store.listOrganizations(context, query.search ?? '', Math.max(1, query.page ?? 1)),
        )
      },
      {
        ...hide,
        query: t.Object({
          search: t.Optional(t.String({ maxLength: 200 })),
          page: t.Optional(t.Integer()),
        }),
      },
    )
    .get(
      '/api/organizations/:id',
      async ({ request, params, query }) => {
        const { context } = await enter(request)
        return answer(
          await store.organizationDetail(context, params.id, Math.max(1, query.page ?? 1)),
        )
      },
      { ...hide, params: id, query: t.Object({ page: t.Optional(t.Integer()) }) },
    )
  return app as unknown as Elysia
}

/** What an action needs, and its name in the audit log. */
/** Actions that end or change the user's login: their open connections are closed. */
const ENDS_CONNECTIONS = new Set(['role', 'ban', 'password', 'sign-out'])

const ACTIONS: Record<string, readonly [keyof Permissions, string] | undefined> = {
  role: ['role', 'user.role_changed'],
  ban: ['ban', 'user.banned'],
  unban: ['ban', 'user.unbanned'],
  password: ['password', 'user.password_set'],
  'sign-out': ['revoke', 'user.signed_out'],
  'reset-two-factor': ['update', 'user.two_factor_reset'],
  'reset-mail': ['update', 'user.reset_mail_sent'],
  'verification-mail': ['update', 'user.verification_mail_sent'],
}

/** The same for one thing of a user that is taken away. */
const REMOVED: Record<string, string | undefined> = {
  sessions: 'user.session_revoked',
  accounts: 'user.account_unlinked',
}

/** Fails at start when the settings would leave the dashboard open to nobody, or to anybody. */
export async function checkDashboard(auth: BetterAuthInstance, options: UserDashboardOptions) {
  const context = await contextOf(auth)
  if (!context?.tables || !context.internalAdapter)
    throw new Error(
      'betterAuth({ dashboard }) needs an instance made by betterAuth() of better-auth 1.7 or newer.',
    )
  if (options.allow) return
  const role = context.tables.user?.fields.role as { input?: boolean } | undefined
  if (!role)
    throw new Error(
      "betterAuth({ dashboard }): nobody could open it, because users have no role. Add Better Auth's admin() plugin (from 'better-auth/plugins') to its plugins, or say who may: dashboard: { allow: ({ user }) => user.email === 'you@example.com' }.",
    )
  if (role.input !== false)
    throw new Error(
      "betterAuth({ dashboard }): anyone could sign up with the role 'admin'. Set input: false on the role field in user.additionalFields, so that only the server sets it.",
    )
}
