// What the dashboard reads and changes, through Better Auth's own adapter and endpoints, so its
// database hooks, secondary storage and access control all apply.
import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from 'temenos'
import type { BetterAuthInstance } from '../plugin'
import type { Operator } from './access'
import {
  type ApiCall,
  type AuthContext,
  type Field,
  pluginOf,
  type Row,
  type Where,
} from './context'
import { roleRules, rolesOf, type Section, sections, userFields } from './describe'

export const PAGE_SIZE = 25
const CSV_BATCH = 500
const SECTION_LIMIT = 100
const EXPORT_LIMIT = 1000
const DAY = 86_400_000

const number = (value: number | string) => Number(value) || 0

const pick = (row: Row, names: readonly string[]): Row => {
  const out: Row = { id: row.id }
  for (const name of names) if (row[name] !== undefined) out[name] = row[name]
  return out
}

/** Calls one of `auth.api`'s endpoints as the person at the dashboard; its refusals become ours. */
export async function callApi(
  auth: BetterAuthInstance,
  name: string,
  input: { body?: unknown; headers?: Headers },
): Promise<unknown> {
  const endpoint = (auth.api as unknown as Record<string, ApiCall | undefined>)[name]
  if (!endpoint)
    throw new BadRequestException('Better Auth is not set up for this', { code: 'NOT_CONFIGURED' })
  try {
    return await endpoint(input)
  } catch (error) {
    throw asException(error)
  }
}

/** Better Auth's `APIError` as an HTTP error of the app; anything else stays as it is. */
export function asException(error: unknown): unknown {
  const e = error as {
    name?: string
    statusCode?: number
    body?: { message?: string; code?: string }
  }
  if (e?.name !== 'APIError' || !e.statusCode || e.statusCode < 400) return error
  return new HttpException(e.body?.message, e.statusCode, {
    ...(e.body?.code && { code: e.body.code }),
    cause: error,
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether the text can be asked for as an id: a database with `uuid` or number ids refuses others. */
function looksLikeId(context: AuthContext, text: string): boolean {
  if (context.options.advanced?.database?.generateId === 'serial') return /^\d{1,15}$/.test(text)
  if (context.adapter.id === 'mongodb-adapter')
    return /^[0-9a-f]{24}$/i.test(text) || UUID.test(text)
  return UUID.test(text) || /^[A-Za-z0-9]{32}$/.test(text)
}

export interface UserQuery {
  search: string
  sort: string
  direction: 'asc' | 'desc'
  page: number
  /** Rows on a page. */
  size: number
  filters: Record<string, string>
}

function usersWhere(context: AuthContext, query: UserQuery): Where[] {
  const fields = userFields(context)
  const where: Where[] = []
  for (const [name, value] of Object.entries(query.filters)) {
    const field = fields.find((f) => f.name === name && f.filter)
    if (!field) throw new BadRequestException(`Users cannot be filtered by '${name}'`)
    if (field.type === 'boolean') where.push({ field: name, value: value === 'true' })
    // several roles are kept as `a,b`
    else if (name === 'role') where.push({ field: name, value, operator: 'contains' })
    else where.push({ field: name, value })
  }
  const search = query.search.trim()
  if (search) {
    const inside = ['email', 'name', 'username', 'phoneNumber'].filter(
      (name) => context.tables.user?.fields[name],
    )
    for (const field of inside)
      where.push({
        field,
        value: search,
        operator: 'contains',
        mode: 'insensitive',
        connector: 'OR',
      })
    if (looksLikeId(context, search)) where.push({ field: 'id', value: search, connector: 'OR' })
  }
  return where
}

export async function listUsers(context: AuthContext, query: UserQuery) {
  const names = userFields(context).map((field) => field.name)
  if (!names.includes(query.sort))
    throw new BadRequestException(`Users cannot be sorted by '${query.sort}'`)
  const where = usersWhere(context, query)
  const [rows, total] = await Promise.all([
    context.adapter.findMany({
      model: 'user',
      where,
      limit: query.size,
      offset: (query.page - 1) * query.size,
      sortBy: { field: query.sort, direction: query.direction },
    }),
    context.adapter.count({ model: 'user', where }),
  ])
  return {
    users: rows.map((row) => pick(row, names)),
    total: number(total),
    page: query.page,
    pageSize: query.size,
  }
}

/** One cell of a CSV file. Text a spreadsheet would run as a formula gets a quote in front. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  const text =
    value instanceof Date
      ? value.toISOString()
      : typeof value === 'string'
        ? value
        : JSON.stringify(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/** Every user the query matches as CSV, read a batch at a time, so a large table fits in memory. */
export async function usersCsv(
  context: AuthContext,
  query: Omit<UserQuery, 'page' | 'size'>,
): Promise<ReadableStream<Uint8Array>> {
  const names = ['id', ...userFields(context).map((field) => field.name)]
  let page = 1
  // the first batch before the answer starts, so a wrong filter is still an error
  let batch = (await listUsers(context, { ...query, page, size: CSV_BATCH })).users
  const encoder = new TextEncoder()
  const lines = (rows: Row[]) =>
    rows.map((row) => `${names.map((name) => cell(row[name])).join(',')}\r\n`).join('')
  return new ReadableStream({
    start: (out) => out.enqueue(encoder.encode(`${names.join(',')}\r\n`)),
    async pull(out) {
      if (batch.length > 0) out.enqueue(encoder.encode(lines(batch)))
      if (batch.length < CSV_BATCH) return out.close()
      page++
      batch = (await listUsers(context, { ...query, page, size: CSV_BATCH })).users
    },
  })
}

/** Sign-ups per day for 30 days, totals, and how people sign in. `offset`: minutes behind UTC. */
export async function overview(context: AuthContext, offset: number) {
  const { adapter, tables } = context
  const count = async (model: string, where?: Where[]) =>
    number(await adapter.count({ model, ...(where && { where }) }))
  const now = Date.now()
  const today = Math.floor((now - offset * 60_000) / DAY) * DAY + offset * 60_000
  const days = Array.from({ length: 30 }, (_, i) => today - (29 - i) * DAY)
  const between = (from: number, to: number): Where[] => [
    { field: 'createdAt', operator: 'gte', value: new Date(from) },
    { field: 'createdAt', operator: 'lt', value: new Date(to) },
  ]
  const signUps: { day: string; count: number }[] = []
  // a few at a time: this must not take the app's whole connection pool
  for (let i = 0; i < days.length; i += 5) {
    const counts = await Promise.all(
      days.slice(i, i + 5).map((from) => count('user', between(from, from + DAY))),
    )
    counts.forEach((n, j) => {
      const from = days[i + j] as number
      const day = new Date(from - offset * 60_000).toISOString().slice(0, 10)
      signUps.push({ day, count: n })
    })
  }
  const [total, before, verified] = await Promise.all([
    count('user'),
    count('user', between(today - 59 * DAY, today - 29 * DAY)),
    count('user', [{ field: 'emailVerified', value: true }]),
  ])
  const providers = ['credential', ...context.socialProviders.map((p) => p.id)]
  const methods: { id: string; name: string; count: number }[] = []
  for (const id of providers) {
    if (id === 'credential' && context.options.emailAndPassword?.enabled !== true) continue
    const name =
      id === 'credential'
        ? 'Password'
        : (context.socialProviders.find((p) => p.id === id)?.name ?? id)
    methods.push({ id, name, count: await count('account', [{ field: 'providerId', value: id }]) })
  }
  return {
    total,
    verified,
    signUps,
    newUsers: signUps.reduce((sum, d) => sum + d.count, 0),
    newUsersBefore: before,
    // with sessions only in secondary storage there is no table to count
    activeSessions: tables.session
      ? await count('session', [{ field: 'expiresAt', operator: 'gt', value: new Date(now) }])
      : null,
    banned: tables.user?.fields.banned
      ? await count('user', [{ field: 'banned', value: true }])
      : null,
    organizations: tables.organization ? await count('organization') : null,
    twoFactor: tables.user?.fields.twoFactorEnabled
      ? await count('user', [{ field: 'twoFactorEnabled', value: true }])
      : null,
    passkeys: tables.passkey ? await count('passkey') : null,
    methods,
  }
}

export async function findUser(context: AuthContext, id: string): Promise<Row> {
  const user = await context.internalAdapter.findUserById(id)
  if (!user) throw new NotFoundException('This user does not exist', { code: 'USER_NOT_FOUND' })
  return user
}

/** A session without its token: whoever has the token is the user. */
const SESSION_HIDDEN = new Set(['token', 'userId', 'id'])

async function sessionsOf(context: AuthContext, userId: string) {
  const fields = Object.entries(context.tables.session?.fields ?? {})
    .filter(([name, field]) => field.returned !== false && !SESSION_HIDDEN.has(name))
    .map(([name]) => name)
  const names = fields.length
    ? fields
    : ['createdAt', 'updatedAt', 'expiresAt', 'ipAddress', 'userAgent', 'impersonatedBy']
  const rows = await context.internalAdapter.listSessions(userId)
  return rows
    .filter((row) => new Date(row.expiresAt as string).getTime() > Date.now())
    .map((row) => pick(row, names))
    .sort((a, b) => time(b.updatedAt) - time(a.updatedAt))
}

const time = (value: unknown) => new Date(value as string).getTime() || 0

async function accountsOf(context: AuthContext, userId: string) {
  const rows = await context.internalAdapter.findAccounts(userId)
  return rows.map((row) => ({
    id: row.id,
    providerId: row.providerId,
    accountId: row.accountId,
    createdAt: row.createdAt,
    scope: row.scope ?? null,
  }))
}

export async function userDetail(context: AuthContext, operator: Operator, id: string) {
  const user = await findUser(context, id)
  const found = sections(context)
  const [sessions, accounts, counts] = await Promise.all([
    operator.can.sessions ? sessionsOf(context, id) : null,
    accountsOf(context, id),
    Promise.all(
      found.map((s) =>
        context.adapter.count({ model: s.model, where: [{ field: s.column, value: id }] }),
      ),
    ),
  ])
  return {
    user: pick(
      user,
      userFields(context).map((f) => f.name),
    ),
    sessions,
    accounts,
    sections: found.map((s, i) => ({
      key: s.key,
      label: s.label,
      count: number(counts[i] ?? 0),
      fields: s.fields,
      removable: REMOVABLE.has(s.model),
    })),
  }
}

/** Rows a person may ask support to remove, and that nothing else hangs on. */
const REMOVABLE = new Set(['passkey'])

function sectionOf(context: AuthContext, key: string): Section {
  const found = sections(context).find((s) => s.key === key)
  if (!found) throw new NotFoundException('There is no such data')
  return found
}

export async function sectionRows(
  context: AuthContext,
  key: string,
  userId: string,
  limit = SECTION_LIMIT,
) {
  const section = sectionOf(context, key)
  const rows = await context.adapter.findMany({
    model: section.model,
    where: [{ field: section.column, value: userId }],
    limit,
  })
  const names: Record<string, Record<string, unknown>> = {}
  for (const [field, model] of Object.entries(section.references)) {
    const ids = [...new Set(rows.map((r) => r[field]).filter((v) => typeof v === 'string'))]
    if (ids.length === 0) continue
    const targets = await context.adapter.findMany({
      model,
      where: [{ field: 'id', operator: 'in', value: ids as string[] }],
      limit: ids.length,
    })
    names[field] = Object.fromEntries(targets.map((t) => [String(t.id), t.name]))
  }
  return {
    rows: rows.map((row) =>
      pick(
        row,
        section.fields.map((f) => f.name),
      ),
    ),
    names,
  }
}

/** Checks a value from the form against the field's type and the configuration's own validator. */
async function fieldValue(name: string, field: Field, value: unknown): Promise<unknown> {
  const refuse = (message: string) =>
    new BadRequestException(message, { code: 'INVALID_FIELD', details: { field: name } })
  if (value === null || value === '') {
    if (field.required !== false && name !== 'image') throw refuse('This field is required')
    return null
  }
  let out: unknown = value
  if (Array.isArray(field.type)) {
    if (!field.type.includes(value as string)) throw refuse(`Use one of: ${field.type.join(', ')}`)
  } else if (field.type === 'number') {
    out = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(out)) throw refuse('Use a number')
  } else if (field.type === 'boolean') {
    if (typeof value !== 'boolean') throw refuse('Use true or false')
  } else if (field.type === 'date') {
    out = new Date(value as string)
    if (Number.isNaN((out as Date).getTime())) throw refuse('Use a date')
  } else if (field.type === 'string[]' || field.type === 'number[]') {
    if (!Array.isArray(value)) throw refuse('Use a list')
    out = field.type === 'number[]' ? value.map(Number) : value.map(String)
    if (field.type === 'number[]' && (out as number[]).some((n) => !Number.isFinite(n)))
      throw refuse('Use numbers only')
  } else if (field.type === 'json') {
    if (typeof value !== 'object') throw refuse('Use a JSON object or list')
  } else if (typeof value !== 'string') throw refuse('Use text')
  const result = await field.validator?.input?.['~standard'].validate(out)
  if (result?.issues) throw refuse(result.issues[0]?.message ?? 'This value is not accepted')
  return result && 'value' in result ? result.value : out
}

async function changes(
  context: AuthContext,
  operator: Operator,
  data: Row,
  creating = false,
): Promise<Row> {
  const fields = userFields(context)
  const out: Row = {}
  for (const [name, value] of Object.entries(data)) {
    const field = fields.find((f) => f.name === name)
    const raw = context.tables.user?.fields[name]
    if (field?.edit && !creating && !operator.can[field.edit])
      throw new ForbiddenException('Your account may not do this', { code: 'NOT_PERMITTED' })
    if (!field?.edit || !raw)
      throw new BadRequestException(`'${name}' cannot be changed here`, { code: 'INVALID_FIELD' })
    out[name] = await fieldValue(name, raw, value)
  }
  return out
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function updateUser(
  auth: BetterAuthInstance,
  context: AuthContext,
  operator: Operator,
  id: string,
  data: Row,
  headers: Headers,
): Promise<void> {
  const update = await changes(context, operator, data)
  if (Object.keys(update).length === 0) throw new BadRequestException('Nothing to change')
  await findUser(context, id)
  if (typeof update.email === 'string') {
    update.email = update.email.trim().toLowerCase()
    if (!EMAIL.test(update.email as string))
      throw new BadRequestException('This is not an email address', { code: 'INVALID_FIELD' })
    const taken = await context.internalAdapter.findUserByEmail(update.email as string)
    if (taken && String(taken.user.id) !== id)
      throw new HttpException('Another user has this email address', 409, { code: 'EMAIL_TAKEN' })
  }
  if (pluginOf(context, 'admin')) {
    await callApi(auth, 'adminUpdateUser', { body: { userId: id, data: update }, headers })
    return
  }
  await context.internalAdapter.updateUser(id, { ...update, updatedAt: new Date() })
}

export async function createUser(
  auth: BetterAuthInstance,
  context: AuthContext,
  operator: Operator,
  input: { email: string; name: string; password?: string; role?: string[]; data?: Row },
  headers: Headers,
): Promise<string> {
  const data = await changes(context, operator, input.data ?? {}, true)
  const created = (await callApi(auth, 'createUser', {
    body: {
      email: input.email,
      name: input.name,
      ...(input.password && { password: input.password }),
      ...(input.role?.length && { role: input.role }),
      data,
    },
    headers,
  })) as { user: Row }
  return String(created.user.id)
}

export async function setRoles(
  auth: BetterAuthInstance,
  context: AuthContext,
  operator: Operator,
  id: string,
  roles: string[],
  headers: Headers,
): Promise<void> {
  const rules = roleRules(context)
  const wanted = [...new Set(roles.map((r) => r.trim()).filter(Boolean))]
  if (wanted.length === 0 || wanted.some((r) => r.includes(',')))
    throw new BadRequestException('Give at least one role')
  const unknown = wanted.find((r) => rules.known.length > 0 && !rules.known.includes(r))
  if (unknown) throw new BadRequestException(`There is no role '${unknown}'`)
  const user = await findUser(context, id)
  const has = (list: string[]) => list.some((r) => rules.admin.includes(r))
  if (id === operator.id && has(rolesOf(user)) && !has(wanted))
    throw new BadRequestException('You cannot take away your own admin role', {
      code: 'OWN_ACCOUNT',
    })
  if (pluginOf(context, 'admin')) {
    await callApi(auth, 'setRole', { body: { userId: id, role: wanted }, headers })
    return
  }
  // without the admin plugin the app compares the column as it is: one role
  if (wanted.length > 1) throw new BadRequestException('This app keeps one role per user')
  await context.internalAdapter.updateUser(id, { role: wanted[0], updatedAt: new Date() })
}

export async function removeUser(
  auth: BetterAuthInstance,
  context: AuthContext,
  operator: Operator,
  id: string,
  headers: Headers,
): Promise<void> {
  if (id === operator.id)
    throw new BadRequestException('You cannot delete your own account here', {
      code: 'OWN_ACCOUNT',
    })
  if (pluginOf(context, 'admin')) {
    await callApi(auth, 'removeUser', { body: { userId: id }, headers })
    return
  }
  await findUser(context, id)
  await context.internalAdapter.deleteUser(id)
}

export async function revokeSession(context: AuthContext, userId: string, sessionId: string) {
  const rows = await context.internalAdapter.listSessions(userId)
  const session = rows.find((row) => String(row.id) === sessionId)
  if (!session) throw new NotFoundException('This session has already ended')
  await context.internalAdapter.deleteSession(String(session.token))
}

/** Resolves the provider the account was with, such as `google`. */
export async function unlinkAccount(
  context: AuthContext,
  userId: string,
  accountId: string,
): Promise<string> {
  const rows = await context.internalAdapter.findAccounts(userId)
  const account = rows.find((row) => String(row.id) === accountId)
  if (!account) throw new NotFoundException('This sign-in method has already been removed')
  await context.internalAdapter.deleteAccount(accountId)
  return String(account.providerId)
}

export async function removeRow(context: AuthContext, key: string, userId: string, id: string) {
  const section = sectionOf(context, key)
  if (!REMOVABLE.has(section.model)) throw new BadRequestException('These rows are read-only here')
  await context.adapter.delete({
    model: section.model,
    where: [
      { field: 'id', value: id },
      { field: section.column, value: userId },
    ],
  })
}

/** Turns two-factor sign-in off for someone who lost their device; they can set it up again. */
export async function resetTwoFactor(context: AuthContext, userId: string) {
  if (!context.tables.twoFactor)
    throw new BadRequestException('Two-factor sign-in is not set up', { code: 'NOT_CONFIGURED' })
  await findUser(context, userId)
  await context.internalAdapter.updateUser(userId, {
    twoFactorEnabled: false,
    updatedAt: new Date(),
  })
  await context.adapter.deleteMany({
    model: 'twoFactor',
    where: [{ field: 'userId', value: userId }],
  })
}

/** Everything the dashboard shows about one user, as one JSON document. */
export async function exportUser(
  context: AuthContext,
  operator: Operator,
  id: string,
  userData: Record<string, () => Promise<unknown>>,
) {
  const { user, sessions, accounts, sections: found } = await userDetail(context, operator, id)
  const data: Record<string, unknown> = {}
  for (const section of found)
    data[section.label] = (await sectionRows(context, section.key, id, EXPORT_LIMIT)).rows
  for (const [label, load] of Object.entries(userData)) data[label] = await load()
  return { exportedAt: new Date(), user, sessions, accounts, data }
}

export async function listOrganizations(context: AuthContext, search: string, page: number) {
  const fields = organizationFields(context)
  const where: Where[] = search.trim()
    ? ['name', 'slug'].map((field) => ({
        field,
        value: search.trim(),
        operator: 'contains',
        mode: 'insensitive',
        connector: 'OR',
      }))
    : []
  const [rows, total] = await Promise.all([
    context.adapter.findMany({
      model: 'organization',
      where,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      sortBy: { field: 'createdAt', direction: 'desc' },
    }),
    context.adapter.count({ model: 'organization', where }),
  ])
  const members = await Promise.all(
    rows.map((row) =>
      context.adapter.count({
        model: 'member',
        where: [{ field: 'organizationId', value: String(row.id) }],
      }),
    ),
  )
  return {
    organizations: rows.map((row, i) => ({
      ...pick(row, fields),
      members: number(members[i] ?? 0),
    })),
    total: number(total),
    page,
    pageSize: PAGE_SIZE,
  }
}

const organizationFields = (context: AuthContext) => {
  if (!context.tables.organization)
    throw new NotFoundException('Organizations are not set up', { code: 'NOT_CONFIGURED' })
  return Object.entries(context.tables.organization.fields)
    .filter(([, field]) => field.returned !== false)
    .map(([name]) => name)
}

export async function organizationDetail(context: AuthContext, id: string, page: number) {
  const fields = organizationFields(context)
  const [row] = await context.adapter.findMany({
    model: 'organization',
    where: [{ field: 'id', value: id }],
    limit: 1,
  })
  if (!row) throw new NotFoundException('This organization does not exist')
  const where: Where[] = [{ field: 'organizationId', value: id }]
  const [members, total, invitations] = await Promise.all([
    context.adapter.findMany({
      model: 'member',
      where,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      sortBy: { field: 'createdAt', direction: 'asc' },
    }),
    context.adapter.count({ model: 'member', where }),
    context.adapter.findMany({
      model: 'invitation',
      where: [...where, { field: 'status', value: 'pending' }],
      limit: SECTION_LIMIT,
    }),
  ])
  const users = members.length
    ? await context.adapter.findMany({
        model: 'user',
        where: [{ field: 'id', operator: 'in', value: members.map((m) => String(m.userId)) }],
        limit: members.length,
      })
    : []
  return {
    organization: pick(row, fields),
    members: members.map((m) => {
      const user = users.find((u) => String(u.id) === String(m.userId))
      return {
        id: m.userId,
        role: m.role,
        createdAt: m.createdAt,
        name: user?.name ?? null,
        email: user?.email ?? null,
      }
    }),
    total: number(total),
    page,
    pageSize: PAGE_SIZE,
    invitations: invitations.map((i) => pick(i, ['email', 'role', 'status', 'expiresAt'])),
  }
}
