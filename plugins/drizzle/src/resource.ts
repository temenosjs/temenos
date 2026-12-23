import type {
  TDate,
  TInteger,
  TObject,
  TOptional,
  TSchema,
  TString,
  TUnsafe,
} from '@sinclair/typebox'
import {
  and,
  type Column,
  eq,
  getTableColumns,
  getTableName,
  type SQL,
  type Table,
} from 'drizzle-orm'
import {
  type AuthUser,
  currentTenant,
  currentUser,
  Database,
  ForbiddenException,
  logger,
  NotFoundException,
  provider,
  requireTenant,
  routes,
  t,
  transaction,
} from 'temenos'
import { listQuery, paginated } from 'temenos/schemas'
import { type AuditedOperation, recordRows, selectForUpdate } from './audit-writes'
import { notDeleted, softDeleteColumn } from './columns/soft-delete'
import { updateVersioned } from './columns/update-versioned'
import { deleteWhere, insertReturning, updateReturning } from './dialect'
import { fromTable, type TableSchema } from './from-table'
import { type OwnerFilter, paginateOwned } from './paginate'
import { schemaPerTenantClients } from './tenant-mode'

/** The five routes `resource()` can generate. */
export type Operation = 'list' | 'view' | 'create' | 'update' | 'delete'

/**
 * Who may use an operation: `'public'` (nobody needs to log in), `'auth'` (any logged-in user),
 * a role or roles, `{ owner: 'column' }` (only rows whose column holds the user's id), or your own
 * check against the row.
 */
export type AccessRule =
  | 'public'
  | 'auth'
  | string
  | readonly string[]
  | { owner: string }
  | ((user: AuthUser, row: Record<string, unknown>) => boolean)

export interface ResourceOptions {
  /** URL prefix. Default: the table's name (`books` → `/books`). */
  prefix?: string
  /** OpenAPI tag. Default: from the prefix, as `routes()` does. */
  tag?: string
  /** Who may use each operation. Anything not listed needs a logged-in user. */
  access?: Partial<Record<Operation, AccessRule>>
  /** Columns to keep out of every response (and out of the default inputs). */
  hide?: readonly string[]
  /** Columns a client may filter by, as `?filter[column]=`. */
  filter?: readonly string[]
  /** Columns a client may sort by, as `?sort=column` / `?sort=-column`. */
  sort?: readonly string[]
  /** Columns `?search=` looks through. */
  search?: readonly string[]
  /** A date column for `?from=` and `?to=`. */
  range?: string
  /** Replaces the schemas derived from the table. */
  input?: { create?: TSchema; update?: TSchema }
  /** Which routes to generate. Default: all five. */
  operations?: readonly Operation[]
  /**
   * Writes an audit entry for every create, update and delete, in the same transaction as the
   * change (`books.created`, `books.updated`, `books.deleted`). Values of `hide` columns are not
   * stored. Needs `drizzle(db, { audit: auditTable() })`.
   */
  audit?: boolean
  /**
   * For an app with tenants (`createApp({ tenant })`): `true` says every tenant shares this table
   * on purpose (reference data such as genres), so its rows are not kept apart by tenant.
   *
   * Without it, a table with a tenant column (`tenant_id`) is filtered by the request's tenant on
   * every dialect: a list, a view, an update and a delete only reach the tenant's own rows, a
   * created row gets the tenant, and a request with no tenant finds nothing. A table without the
   * column is refused for a request that has a tenant (unless each tenant has a schema of its own).
   */
  shared?: boolean
}

/**
 * The name of the table's primary-key column, as a literal type. The generated `/:id` path has to
 * be a literal for a typed client to find it, so the runtime name is cast to this.
 */
export type PrimaryKeyOf<T extends Table> = Extract<
  {
    [K in keyof T['_']['columns']]: T['_']['columns'][K]['_'] extends { isPrimaryKey: true }
      ? K
      : never
  }[keyof T['_']['columns']],
  string
>

/** The URL prefix a resource is mounted at, as a literal type, for the same reason. */
export type PrefixOf<
  T extends Table,
  Options extends ResourceOptions,
> = Options['prefix'] extends string ? Options['prefix'] : `/${T['_']['name']}`

/** Columns the framework fills in; a client never sends them. */
const MANAGED = ['createdAt', 'updatedAt', 'deletedAt', 'version', 'createdBy', 'updatedBy']
type Managed = (typeof MANAGED)[number]

/** `hide` as a union of literals, so the schemas keep their field types. */
type Hidden<Options extends ResourceOptions> = Options['hide'] extends readonly string[]
  ? Options['hide'][number]
  : never

/** What a client may never send: the key, the framework's own columns, and anything hidden. */
type NotInput<T extends Table, Options extends ResourceOptions> =
  | PrimaryKeyOf<T>
  | Managed
  | Hidden<Options>

/** The body schema of `create`/`update`: the user's own when given, else the one from the table. */
type InputOf<
  T extends Table,
  Options extends ResourceOptions,
  Mode extends 'insert' | 'update',
  Key extends 'create' | 'update',
> =
  Options['input'] extends Record<Key, infer S extends TSchema>
    ? S
    : TUnsafe<TableSchema<T, { mode: Mode; omit: readonly NotInput<T, Options>[] }>>

/**
 * The query a generated list route accepts. `listQuery()` types every filter field from the item
 * schema, which is too large for TypeScript to serialise once the table is generic (ADR-031), so a
 * resource declares the shape and leaves the per-field types to run-time validation.
 */
export type ResourceQuery = TObject<{
  page: TOptional<TInteger>
  limit: TOptional<TInteger>
  filter: TOptional<TObject<Record<string, TSchema>>>
  sort: TOptional<TString>
  search: TOptional<TString>
  from: TOptional<TDate>
  to: TOptional<TDate>
}>

/** What `listQuery()` and `paginate()` both get, with the option literals kept. */
type Browsing<Options extends ResourceOptions> = {
  filter: Options['filter']
  sort: Options['sort']
  search: Options['search']
  range: Options['range']
}

function primaryKey(table: Table): { key: string; column: Column } {
  const columns = getTableColumns(table) as Record<string, Column>
  for (const [key, column] of Object.entries(columns)) {
    if ((column as unknown as { primary?: boolean }).primary) return { key, column }
  }
  throw new Error(
    `resource() needs a primary key, and the table '${getTableName(table)}' has none. Add one, or write the routes by hand with routes().`,
  )
}

/**
 * The route options an access rule turns into; the rest is checked in the handler.
 *
 * Only `public` is declared to the type system. `role` is spread in at run time and checked by the
 * `role` macro: its allowed values come from the app's own `AuthUser`, which a plugin cannot know.
 */
interface Guard {
  public?: boolean
}

/** Route options that enforce `access` before the handler runs: `public`, `role`, or nothing. */
function guardOf(rule: AccessRule | undefined): Guard {
  if (rule === undefined || rule === 'auth') return {}
  if (rule === 'public') return { public: true }
  // `role` is spread into the route options at run time and checked by the `role` macro. Its
  // allowed values come from the app's own `AuthUser`, which a plugin cannot name, so it is not
  // part of `Guard` and is carried through as an untyped extra.
  if (typeof rule === 'string') return { role: rule } as unknown as Guard
  if (Array.isArray(rule)) return { role: rule } as unknown as Guard
  return {} // owner and functions need the row, so they are checked in the handler
}

/** The filter an `{ owner }` rule adds to a list, so a user only ever counts their own rows. */
function ownerFilter(
  rule: AccessRule | undefined,
  columns: Record<string, Column>,
): OwnerFilter | undefined {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) || !('owner' in rule))
    return undefined
  const column = columns[rule.owner]
  if (!column) {
    throw new Error(
      `resource() access { owner: '${rule.owner}' } names a column the table does not have.`,
    )
  }
  return { column, value: currentUser()?.id ?? null }
}

/** Throws 403 unless `rule` lets the current user touch `row`. Row-level rules only. */
function checkRow(rule: AccessRule | undefined, row: Record<string, unknown>): void {
  if (!rule || typeof rule === 'string' || Array.isArray(rule)) return
  const user = currentUser()
  if (!user) throw new ForbiddenException()
  if (typeof rule === 'function') {
    if (!rule(user, row)) throw new ForbiddenException()
    return
  }
  if ('owner' in rule && row[rule.owner] !== user.id) throw new ForbiddenException()
}

/** The columns any `{ owner }` rule names: `resource()` fills them from the logged-in user. */
function ownerColumns(access: Partial<Record<Operation, AccessRule>>): string[] {
  const names = new Set<string>()
  for (const rule of Object.values(access)) {
    if (rule && typeof rule === 'object' && !Array.isArray(rule) && 'owner' in rule) {
      names.add(rule.owner)
    }
  }
  return [...names]
}

/** `{ owner }` on a list becomes a filter; a function cannot, so say so at startup. */
function checkListRule(rule: AccessRule | undefined, where: string): void {
  if (typeof rule === 'function') {
    throw new Error(
      `resource() access.${where} cannot be a function: a list is paginated in the database, so rows cannot be checked one by one. Use { owner: 'column' }, a role, or write the route with routes().`,
    )
  }
}

interface CrudClient {
  select(fields?: Record<string, unknown>): {
    from(table: Table): { where(c: SQL | undefined): PromiseLike<Record<string, unknown>[]> }
  }
  insert(table: Table): {
    values(v: Record<string, unknown>): { returning(): PromiseLike<Record<string, unknown>[]> }
  }
  update(table: Table): {
    set(v: Record<string, unknown>): {
      where(c: SQL | undefined): { returning(): PromiseLike<Record<string, unknown>[]> }
    }
  }
  delete(table: Table): {
    where(c: SQL | undefined): { returning(): PromiseLike<Record<string, unknown>[]> }
  }
}

const db = () => provider(Database).client as CrudClient

/**
 * CRUD for one table in one call: `GET /`, `GET /:id`, `POST /`, `PATCH /:id` and `DELETE /:id`,
 * with paging, filters, search, validation, docs and the right status codes. Returns a normal
 * Elysia instance, so you can add routes to it — and declaring the same method and path after it
 * replaces the generated one.
 *
 * A shortcut for simple tables, not the centre of the framework: when a rule outgrows `access`,
 * write the module with `routes()` instead.
 *
 * @example
 * import { resource } from '@temenosjs/drizzle'
 *
 * export const bookRoutes = resource(books, {
 *   access: { list: 'auth', view: 'auth', create: 'admin', update: 'admin', delete: 'admin' },
 *   hide: ['ownerId'],
 *   filter: ['available'],
 *   sort: ['title', 'createdAt'],
 *   search: ['title', 'author'],
 * }).post('/:id/retire', ({ params }) => bookService.retire(params.id))
 */
export function resource<const T extends Table, const Options extends ResourceOptions>(
  table: T,
  options: Options = {} as Options,
) {
  const columns = getTableColumns(table) as Record<string, Column>
  const { key, column: pk } = primaryKey(table)
  const pkKey = key as PrimaryKeyOf<T>
  const hide = options.hide ?? []
  const access = options.access ?? {}
  const operations = options.operations ?? (['list', 'view', 'create', 'update', 'delete'] as const)
  const wanted = (op: Operation) => operations.includes(op)

  checkListRule(access.list, 'list')
  checkListRule(access.create, 'create')
  // an owner column belongs to the server, not the client: it is never an input, always the user
  const owners = ownerColumns(access)
  for (const name of owners) {
    if (!columns[name]) {
      throw new Error(
        `resource() access { owner: '${name}' } names a column the table does not have.`,
      )
    }
  }

  // the `tenantId()` column fills itself from the request's tenant: a client that could send it would
  // write into another tenant wherever row-level security is not what stops it
  const tenantColumns = Object.entries(columns as Record<string, { name?: string }>)
    .filter(([, column]) => column.name === 'tenant_id')
    .map(([key]) => key)
  // The tenant's own rows only, on every dialect: row-level security does the same where it is on,
  // and nothing else does on MySQL, SQLite or Postgres without it.
  const tenantKey = tenantColumns[0]
  const tenantColumn = tenantKey === undefined ? undefined : columns[tenantKey]
  let warnedNoTenant = false
  /**
   * The tenant this request may reach rows of: `undefined` when the table is not kept apart by
   * tenant (`shared`, or schema per tenant), `null` when it is and the request has no tenant.
   */
  const tenantOf = (): string | null | undefined => {
    if (options.shared) return undefined
    const tenant = currentTenant()
    if (!tenantColumn) {
      if (tenant !== null && !schemaPerTenantClients.has(provider(Database).client)) {
        throw new Error(
          `resource(): the table '${getTableName(table)}' has no tenant column (tenant_id) and this request has a tenant, so every tenant would read and change the same rows. Add the column (tenantId() on Postgres, a text column named 'tenant_id' elsewhere), or pass { shared: true } when every tenant shares this table on purpose.`,
        )
      }
      return undefined
    }
    if (tenant === null && !warnedNoTenant) {
      warnedNoTenant = true
      logger.warn(
        `resource(): the table '${getTableName(table)}' has a tenant column and a request came without a tenant, so it found no rows. Pass { shared: true } if these rows are not kept apart by tenant.`,
      )
    }
    return tenant
  }
  const tenantFilter = (tenant: string | null | undefined): OwnerFilter | undefined =>
    tenant == null || !tenantColumn ? undefined : { column: tenantColumn, value: tenant }
  const Item = fromTable(table, { omit: hide as readonly Hidden<Options>[] })
  const Create = (options.input?.create ??
    fromTable(table, {
      mode: 'insert',
      omit: [pkKey, ...MANAGED, ...hide, ...owners, ...tenantColumns] as readonly NotInput<
        T,
        Options
      >[],
    })) as InputOf<T, Options, 'insert', 'create'>
  const versioned = 'version' in columns
  const derivedUpdate = fromTable(table, {
    mode: 'update',
    omit: [pkKey, ...MANAGED, ...hide, ...owners, ...tenantColumns] as readonly NotInput<
      T,
      Options
    >[],
  }) as unknown as { properties: Record<string, TSchema> }
  // With version(), a client sends the version it read, so an edit made from a stale copy is a
  // 409 STALE_VERSION instead of overwriting the change it never saw.
  const Update = (options.input?.update ??
    (versioned
      ? t.Object({
          ...derivedUpdate.properties,
          version: t.Integer({
            minimum: 1,
            description:
              'The version you read. A newer one in the database answers 409 STALE_VERSION.',
          }),
        })
      : derivedUpdate)) as InputOf<T, Options, 'update', 'update'>

  const Id = t.Object({
    [pkKey]:
      (pk as unknown as { dataType?: string }).dataType === 'number' ? t.Numeric() : t.String(),
  })
  const idOf = (params: Record<string, unknown>) => params[pkKey]
  const browsing = {
    ...(options.filter && { filter: options.filter }),
    ...(options.sort && { sort: options.sort }),
    ...(options.search && { search: options.search }),
    ...(options.range && { range: options.range }),
  } as unknown as Browsing<Options>

  /** One row that is not deleted and belongs to the request's tenant; a row of another tenant is not found. */
  const live = (id: unknown): SQL | undefined => {
    const tenant = tenantOf()
    if (tenant === null) throw new NotFoundException()
    return and(
      eq(pk, id),
      notDeleted(table),
      tenant === undefined || !tenantColumn ? undefined : eq(tenantColumn, tenant),
    )
  }
  const load = async (id: unknown) => {
    const [row] = await db().select().from(table).where(live(id))
    if (!row) throw new NotFoundException()
    return row
  }
  // with `audit`, a write and its entry share a transaction, and the row is locked while it is
  // read, so the entry's old values are the ones that were replaced
  const writing = <R>(work: () => Promise<R>) =>
    options.audit || currentTenant() !== null ? transaction(work) : work()
  // a request with a tenant runs in a transaction, which is where `drizzle({ tenant })` applies the
  // tenant: without it, row-level security shows nothing and schema-per-tenant reads `public`
  const scoped = <R>(work: () => Promise<R>) =>
    currentTenant() !== null ? transaction(work) : work()
  const loadToWrite = async (id: unknown) => {
    if (!options.audit) return load(id)
    const [row] = await selectForUpdate(db(), table, live(id))
    if (!row) throw new NotFoundException()
    return row
  }
  const record = async (
    operation: AuditedOperation,
    rows: { before?: Record<string, unknown>; after?: Record<string, unknown> },
  ) => {
    if (options.audit) await recordRows(table, operation, [rows], { hide })
  }

  const prefix = (options.prefix ?? `/${getTableName(table)}`) as PrefixOf<T, Options>
  const base = routes(prefix, {
    ...(options.tag && { tag: options.tag }),
  })

  // the handlers take only what they read, so Elysia's full context stays assignable to them
  const listOwner = () => ownerFilter(access.list, columns)
  const listHandler = ({ query }: { query: unknown }) =>
    scoped(async () => {
      const tenant = tenantOf()
      if (tenant === null) {
        const { page = 1, limit = 20 } = query as { page?: number; limit?: number }
        return { data: [], meta: { page, limit, total: 0, totalPages: 1 } }
      }
      return paginateOwned(table, query as never, browsing, listOwner(), tenantFilter(tenant))
    }) as never
  const listOptions = {
    query: listQuery(Item, browsing) as unknown as ResourceQuery,
    response: paginated(Item),
    ...guardOf(access.list),
  }

  const viewHandler = async ({ params }: { params: unknown }) => {
    const row = await scoped(() => load(idOf(params as Record<string, unknown>)))
    checkRow(access.view, row)
    // the response schema decides the shape a client sees; it is what Eden reads
    return row as never
  }
  const viewOptions = { params: Id, response: Item, ...guardOf(access.view) }

  const createHandler = async ({ body }: { body: unknown }) => {
    const values = { ...(body as Record<string, unknown>) }
    // the tenant is the request's, whatever a body schema of the app's own let through
    for (const column of tenantColumns) delete values[column]
    if (tenantOf() !== undefined && tenantKey !== undefined) values[tenantKey] = requireTenant()
    for (const column of owners) values[column] = currentUser()?.id ?? null
    checkRow(access.create, values)
    return (await writing(async () => {
      const [row] = await insertReturning(db(), table, [values])
      if (row) await record('created', { after: row })
      return row
    })) as never
  }
  const createOptions = { body: Create, response: Item, ...guardOf(access.create) }

  const updateHandler = async ({ params, body }: { params: unknown; body: unknown }) =>
    (await writing(async () => {
      const row = await loadToWrite(idOf(params as Record<string, unknown>))
      checkRow(access.update, row)
      const { version: sent, ...changes } = body as Record<string, unknown>
      for (const column of tenantColumns) delete changes[column] // a row never moves to another tenant
      let next: Record<string, unknown> | undefined
      if (versioned) {
        // the client's version; a custom `input.update` without one falls back to the row just read
        const version = typeof sent === 'number' ? sent : (row.version as number)
        next = await updateVersioned(
          table as never,
          { id: row[pkKey] as never, version },
          changes as never,
        )
      } else {
        ;[next] = await updateReturning(db(), table, changes, live(row[pkKey]))
      }
      if (!next) throw new NotFoundException()
      await record('updated', { before: row, after: next })
      return next
    })) as never
  const updateOptions = { params: Id, body: Update, response: Item, ...guardOf(access.update) }

  const deleteHandler = ({ params }: { params: unknown }) =>
    writing(async () => {
      const row = await loadToWrite(idOf(params as Record<string, unknown>))
      checkRow(access.delete, row)
      const id = row[pkKey]
      if (softDeleteColumn(table)) {
        const [after] = await updateReturning(db(), table, { deletedAt: new Date() }, live(id))
        if (after) await record('deleted', { before: row, after })
        return undefined
      }
      await deleteWhere(db(), table, live(id))
      await record('deleted', { before: row })
      return undefined
    })
  const deleteOptions = { params: Id, ...guardOf(access.delete) }

  // One unbroken chain, so Eden sees every generated route (DESIGN §2.4). A branch here would make
  // the instance type a union, which a typed client cannot index. Only called when every operation
  // is wanted: Elysia registers a route as soon as the method is called.
  const buildAll = () =>
    base
      .get('/', listHandler, listOptions)
      .get(`/:${pkKey}`, viewHandler, viewOptions)
      .post('/', createHandler, createOptions)
      .patch(`/:${pkKey}`, updateHandler, updateOptions)
      .delete(`/:${pkKey}`, deleteHandler, deleteOptions)

  if (!options.operations) return buildAll()

  // `operations` has to branch. The routes left out are not registered; the type still names them,
  // so calling an excluded one is a 404 rather than a type error — `operations` is for read-only
  // resources, not for fine slicing (ADR-031).
  let built = base as never
  if (wanted('list')) built = (built as typeof base).get('/', listHandler, listOptions) as never
  if (wanted('view')) {
    built = (built as typeof base).get(`/:${pkKey}`, viewHandler, viewOptions) as never
  }
  if (wanted('create')) {
    built = (built as typeof base).post('/', createHandler, createOptions) as never
  }
  if (wanted('update')) {
    built = (built as typeof base).patch(`/:${pkKey}`, updateHandler, updateOptions) as never
  }
  if (wanted('delete')) {
    built = (built as typeof base).delete(`/:${pkKey}`, deleteHandler, deleteOptions) as never
  }
  return built as unknown as ReturnType<typeof buildAll>
}
