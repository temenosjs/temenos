import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { CliError } from '../errors'
import { addImport, declares, removeImport } from '../gen/ast'
import { pascal } from '../gen/names'
import { inspectApp } from '../inspect/worker'
import type { Command, CommandContext } from '../runner'
import { templatesRoot } from '../templates'
import { note, out, success } from '../ui'

interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

const OPERATIONS = ['list', 'view', 'create', 'update', 'delete'] as const
type Operation = (typeof OPERATIONS)[number]
/** Columns the framework fills in, as `resource()` leaves them out of the inputs. */
const MANAGED = ['createdAt', 'updatedAt', 'deletedAt', 'version', 'createdBy', 'updatedBy']

type Rule =
  | { kind: 'auth' }
  | { kind: 'public' }
  | { kind: 'role'; roles: string[]; text: string }
  | { kind: 'owner'; column: string }
  | { kind: 'fn'; text: string }

interface Table {
  tableName: string
  columns: string[]
  primaryKey: { key: string; numeric: boolean } | null
  version: boolean
  softDelete: boolean
}

const q = (s: string) => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
const list = (items: readonly string[]) => `[${items.map(q).join(', ')}]`

function cannotEject(file: string, why: string): CliError {
  return new CliError(
    'CANNOT_EJECT',
    `${file}: ${why}. Nothing was changed; write the routes by hand with routes() instead.`,
  )
}

function parseFile(file: string, source: string): Node[] {
  const result = parseSync(file, source, { lang: 'ts' })
  if (result.errors.length > 0)
    throw cannotEject(file, `it does not parse (${result.errors[0]?.message ?? 'syntax error'})`)
  return (result.program as unknown as { body: Node[] }).body
}

// ------------------------------------------------------------ reading resource(table, { ... })

/** Finds `resource(...)` anywhere in the file's top-level statements. */
function findResource(node: unknown): Node | undefined {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findResource(item)
      if (found) return found
    }
    return undefined
  }
  if (typeof node !== 'object' || node === null) return undefined
  const n = node as Node
  if (
    n.type === 'CallExpression' &&
    (n.callee as Node).type === 'Identifier' &&
    (n.callee as Node).name === 'resource'
  )
    return n
  for (const [key, value] of Object.entries(n)) {
    if (key === 'type' || key === 'start' || key === 'end') continue
    const found = findResource(value)
    if (found) return found
  }
  return undefined
}

const keyOf = (p: Node): string | undefined => {
  const k = p.key as Node | undefined
  return (k?.name ?? k?.value) as string | undefined
}

function strings(file: string, source: string, node: Node, what: string): string[] {
  const items =
    node.type === 'ArrayExpression'
      ? (node.elements as Node[])
      : node.type === 'Literal' && typeof node.value === 'string'
        ? [node]
        : undefined
  if (!items || items.some((e) => e.type !== 'Literal' || typeof e.value !== 'string'))
    throw cannotEject(
      file,
      `'${what}' is not a plain list of strings (${source.slice(node.start, node.end)})`,
    )
  return items.map((e) => e.value as string)
}

function ruleOf(file: string, source: string, node: Node, op: string): Rule {
  const text = source.slice(node.start, node.end)
  if (node.type === 'Literal' && typeof node.value === 'string') {
    if (node.value === 'auth') return { kind: 'auth' }
    if (node.value === 'public') return { kind: 'public' }
    return { kind: 'role', roles: [node.value], text }
  }
  if (node.type === 'ArrayExpression')
    return { kind: 'role', roles: strings(file, source, node, `access.${op}`), text }
  if (node.type === 'ObjectExpression') {
    const owner = (node.properties as Node[]).find((p) => keyOf(p) === 'owner')
    const value = owner?.value as Node | undefined
    if (value?.type === 'Literal' && typeof value.value === 'string')
      return { kind: 'owner', column: value.value }
  }
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression')
    return { kind: 'fn', text }
  throw cannotEject(
    file,
    `access.${op} (${text}) is not a role, a list of roles, { owner: '...' } or a function written in place`,
  )
}

interface Spec {
  call: Node
  table: string
  prefix: string | undefined
  tag: string | undefined
  access: Partial<Record<Operation, Rule>>
  hide: string[]
  filter: string[]
  sort: string[]
  search: string[]
  range: string | undefined
  input: { create?: string; update?: string }
  operations: Operation[]
  audit: boolean
}

function readResource(file: string, source: string): Spec {
  const call = findResource(parseFile(file, source))
  if (!call)
    throw new CliError(
      'NOT_A_RESOURCE',
      `${file} has no resource(...) call: there is nothing to eject.`,
    )
  const [tableNode, optionsNode] = call.arguments as (Node | undefined)[]
  if (tableNode?.type !== 'Identifier')
    throw cannotEject(file, 'the first argument of resource() is not a plain table name')
  const spec: Spec = {
    call,
    table: tableNode.name as string,
    prefix: undefined,
    tag: undefined,
    access: {},
    hide: [],
    filter: [],
    sort: [],
    search: [],
    range: undefined,
    input: {},
    operations: [...OPERATIONS],
    audit: false,
  }
  if (!optionsNode) return spec
  if (optionsNode.type !== 'ObjectExpression')
    throw cannotEject(file, 'the options of resource() are not an object written in place')
  for (const p of optionsNode.properties as Node[]) {
    const key = keyOf(p)
    const value = p.value as Node
    if (p.type !== 'Property' || !key)
      throw cannotEject(file, 'the options of resource() use a spread or a computed key')
    if (key === 'prefix' || key === 'tag' || key === 'range') {
      if (value.type !== 'Literal' || typeof value.value !== 'string')
        throw cannotEject(file, `'${key}' is not a plain string`)
      spec[key] = value.value
    } else if (key === 'hide' || key === 'filter' || key === 'sort' || key === 'search') {
      spec[key] = strings(file, source, value, key)
    } else if (key === 'operations') {
      spec.operations = strings(file, source, value, key) as Operation[]
    } else if (key === 'audit') {
      if (value.type !== 'Literal' || typeof value.value !== 'boolean')
        throw cannotEject(file, "'audit' is not a plain true or false")
      spec.audit = value.value
    } else if (key === 'access') {
      if (value.type !== 'ObjectExpression')
        throw cannotEject(file, "'access' is not an object written in place")
      for (const a of value.properties as Node[]) {
        const op = keyOf(a) as Operation | undefined
        if (!op || !(OPERATIONS as readonly string[]).includes(op))
          throw cannotEject(file, `access has an unknown operation '${op}'`)
        spec.access[op] = ruleOf(file, source, a.value as Node, op)
      }
    } else if (key === 'input') {
      if (value.type !== 'ObjectExpression')
        throw cannotEject(file, "'input' is not an object written in place")
      for (const a of value.properties as Node[]) {
        const k = keyOf(a)
        if (k === 'create' || k === 'update')
          spec.input[k] = source.slice((a.value as Node).start, (a.value as Node).end)
      }
    } else {
      throw cannotEject(file, `the option '${key}' is not one resource() knows`)
    }
  }
  return spec
}

// ------------------------------------------------------------ writing the plain code

const ownerOf = (spec: Spec): string[] => [
  ...new Set(Object.values(spec.access).flatMap((r) => (r?.kind === 'owner' ? [r.column] : []))),
]

function guardOptions(rule: Rule | undefined): string[] {
  if (rule?.kind === 'public') return ['public: true']
  if (rule?.kind === 'role') return [`role: ${rule.text}`]
  return []
}

interface Pieces {
  routes: string
  service: string
  schema: string
  /** Names the generated code needs, by import source. */
  serviceImports: [string, string[]][]
  routeImports: [string, string[]][]
}

function build(
  spec: Spec,
  table: Table,
  module: { name: string; camel: string },
  dbImport: string,
): Pieces {
  const Name = pascal(module.name)
  const [Item, Create, Update] = [`${Name}Item`, `${Name}Create`, `${Name}Update`]
  const service = `${module.camel}Service`
  const pk = table.primaryKey as { key: string; numeric: boolean }
  const wanted = (op: Operation) => spec.operations.includes(op)
  // with `audit: true` the writes go through the functions that record them
  const audited = (op: Operation) => spec.audit && wanted(op)
  const hideInAudit = spec.hide.length ? `, { hide: ${list(spec.hide)} }` : ''
  const owners = ownerOf(spec)
  const T = spec.table
  const idType = pk.numeric ? 'number' : 'string'
  const prefix = spec.prefix ?? `/${table.tableName}`
  const managed = MANAGED.filter((c) => table.columns.includes(c))

  // ---- schema
  const omitItem = spec.hide.length ? `, { omit: ${list(spec.hide)} }` : ''
  const omitInput = [pk.key, ...managed, ...spec.hide, ...owners]
  const lines = [`export const ${Item} = fromTable(${T}${omitItem})`]
  lines.push(
    spec.input.create
      ? `export const ${Create} = ${spec.input.create}`
      : `export const ${Create} = fromTable(${T}, { mode: 'insert', omit: ${list(omitInput)} })`,
  )
  lines.push(
    spec.input.update
      ? `export const ${Update} = ${spec.input.update}`
      : table.version
        ? // the client sends the version it read: a stale copy is a 409 STALE_VERSION
          `export const ${Update} = t.Intersect([\n  fromTable(${T}, { mode: 'update', omit: ${list(omitInput)} }),\n  t.Object({ version: t.Integer({ minimum: 1 }) }),\n])`
        : `export const ${Update} = fromTable(${T}, { mode: 'update', omit: ${list(omitInput)} })`,
  )
  const schema = lines.join('\n')

  // ---- service
  const userFor = (op: Operation): boolean => {
    const rule = spec.access[op]
    if (op === 'create') return owners.length > 0 || rule?.kind === 'fn'
    return rule?.kind === 'owner' || rule?.kind === 'fn'
  }
  const userParam = (op: Operation) => (userFor(op) ? ', user: AuthUser' : '')
  const check = (op: Operation): string => {
    const rule = spec.access[op]
    if (rule?.kind === 'owner')
      return `    if (row.${rule.column} !== user.id) throw new ForbiddenException()\n`
    if (rule?.kind === 'fn')
      return `    if (!(${rule.text})(user, row)) throw new ForbiddenException()\n`
    return ''
  }
  const needsLoad = wanted('view') || wanted('update') || wanted('delete')
  const helpers: string[] = []
  helpers.push(
    table.softDelete
      ? `const live = (id: ${idType}) => and(eq(${T}.${pk.key}, id), notDeleted(${T}))`
      : `const live = (id: ${idType}) => eq(${T}.${pk.key}, id)`,
  )
  if (needsLoad)
    helpers.push(
      `async function load(id: ${idType}) {\n  const [row] = await db.select().from(${T}).where(live(id))\n  if (!row) throw new NotFoundException()\n  return row\n}`,
    )
  const methods: string[] = []
  if (wanted('list')) {
    const browse = [
      spec.filter.length && `filter: ${list(spec.filter)}`,
      spec.sort.length && `sort: ${list(spec.sort)}`,
      spec.search.length && `search: ${list(spec.search)}`,
      spec.range && `range: ${q(spec.range)}`,
    ].filter(Boolean) as string[]
    const owner =
      spec.access.list?.kind === 'owner'
        ? (spec.access.list as { column: string }).column
        : undefined
    if (owner) browse.push(`where: eq(${T}.${owner}, user.id)`)
    methods.push(
      `  list(query: ListQueryValues${userParam('list')}) {\n    return paginate(${T}, query${browse.length ? `, { ${browse.join(', ')} }` : ''}) as Promise<Page<Static<typeof ${Item}>>>\n  },`,
    )
  }
  if (wanted('view'))
    methods.push(
      `  async view(id: ${idType}${userParam('view')}) {\n    const row = await load(id)\n${check('view')}    return row\n  },`,
    )
  if (wanted('create')) {
    const values = owners.length
      ? `{ ...body, ${owners.map((c) => `${c}: user.id`).join(', ')} }`
      : 'body'
    methods.push(
      `  async create(body: Static<typeof ${Create}>${userParam('create')}) {\n    const [row] = await ${spec.audit ? `insertAudited(${T}, ${values}${hideInAudit})` : `db.insert(${T}).values(${values}).returning()`}\n    if (!row) throw new Error('the insert returned no row')\n    return row\n  },`,
    )
  }
  if (wanted('update')) {
    const write = table.version
      ? `    const { version, ...changes } = body as typeof body & { version?: number }\n    return updateVersioned(${T}, { id: row.id, version: version ?? row.version }, changes${spec.audit ? `, { audit: true${spec.hide.length ? `, hide: ${list(spec.hide)}` : ''} }` : ''})\n`
      : `    const [next] = await ${spec.audit ? `updateAudited(${T}, live(row.${pk.key}), body${hideInAudit})` : `db.update(${T}).set(body).where(live(row.${pk.key})).returning()`}\n    if (!next) throw new NotFoundException()\n    return next\n`
    methods.push(
      `  async update(id: ${idType}, body: Static<typeof ${Update}>${userParam('update')}) {\n    const row = await load(id)\n${check('update')}${write}  },`,
    )
  }
  if (wanted('delete')) {
    const write = spec.audit
      ? `    await deleteAudited(${T}, eq(${T}.${pk.key}, row.${pk.key})${hideInAudit})\n`
      : table.softDelete
        ? `    await db.update(${T}).set({ deletedAt: new Date() }).where(live(row.${pk.key}))\n`
        : `    await db.delete(${T}).where(eq(${T}.${pk.key}, row.${pk.key}))\n`
    methods.push(
      `  async remove(id: ${idType}${userParam('delete')}) {\n    const row = await load(id)\n${check('delete')}${write}  },`,
    )
  }
  const anyRowCheck = (['view', 'update', 'delete'] as const).some(
    (op) => wanted(op) && (spec.access[op]?.kind === 'owner' || spec.access[op]?.kind === 'fn'),
  )
  const anyUser = OPERATIONS.some((op) => wanted(op) && userFor(op))
  const temenosNames = [
    ...(needsLoad || (wanted('update') && !table.version) ? ['NotFoundException'] : []),
    ...(anyRowCheck ? ['ForbiddenException'] : []),
    ...(anyUser ? ['type AuthUser'] : []),
  ]
  const serviceImports: [string, string[]][] = [
    ['drizzle-orm', table.softDelete ? ['and', 'eq'] : ['eq']],
    ['temenos', temenosNames],
    [
      '@temenosjs/drizzle',
      [
        ...(wanted('list') ? ['paginate', 'type ListQueryValues', 'type Page'] : []),
        ...(audited('create') ? ['insertAudited'] : []),
        ...(audited('update') && !table.version ? ['updateAudited'] : []),
        ...(audited('delete') ? ['deleteAudited'] : []),
      ],
    ],
    [
      '@temenosjs/drizzle/columns',
      [
        ...(table.softDelete ? ['notDeleted'] : []),
        ...(wanted('update') && table.version ? ['updateVersioned'] : []),
      ],
    ],
    // every query of an audited resource that has no read of its own goes through those functions
    [dbImport, needsLoad || (wanted('create') && !spec.audit) ? ['db'] : []],
  ]
  const serviceSchemaNames = [
    T,
    ...(wanted('list') ? [Item] : []),
    ...(wanted('create') ? [Create] : []),
    ...(wanted('update') ? [Update] : []),
  ]

  // ---- routes
  const routeLines: string[] = []
  const idParams = `params: t.Object({ ${pk.key}: ${pk.numeric ? 't.Numeric()' : 't.String()'} })`
  const opt = (...parts: string[]) =>
    `{\n${parts
      .filter(Boolean)
      .map((p) => `    ${p},`)
      .join('\n')}\n  }`
  const userArg = (op: Operation) => (userFor(op) ? ', user' : '')
  if (wanted('list')) {
    const browse = [
      spec.filter.length && `filter: ${list(spec.filter)}`,
      spec.sort.length && `sort: ${list(spec.sort)}`,
      spec.search.length && `search: ${list(spec.search)}`,
      spec.range && `range: ${q(spec.range)}`,
    ].filter(Boolean) as string[]
    routeLines.push(
      `  .get('/', ({ query${userArg('list')} }) => ${service}.list(query${userArg('list')}), ${opt(`query: listQuery(${Item}${browse.length ? `, { ${browse.join(', ')} }` : ''})`, `response: paginated(${Item})`, ...guardOptions(spec.access.list))})`,
    )
  }
  if (wanted('view'))
    routeLines.push(
      `  .get('/:${pk.key}', ({ params${userArg('view')} }) => ${service}.view(params.${pk.key}${userArg('view')}), ${opt(idParams, `response: ${Item}`, ...guardOptions(spec.access.view))})`,
    )
  if (wanted('create'))
    routeLines.push(
      `  .post('/', ({ body${userArg('create')} }) => ${service}.create(body${userArg('create')}), ${opt(`body: ${Create}`, `response: ${Item}`, ...guardOptions(spec.access.create))})`,
    )
  if (wanted('update'))
    routeLines.push(
      `  .patch('/:${pk.key}', ({ params, body${userArg('update')} }) => ${service}.update(params.${pk.key}, body${userArg('update')}), ${opt(idParams, `body: ${Update}`, `response: ${Item}`, ...guardOptions(spec.access.update))})`,
    )
  if (wanted('delete'))
    routeLines.push(
      `  .delete('/:${pk.key}', ({ params${userArg('delete')} }) => ${service}.remove(params.${pk.key}${userArg('delete')}), ${opt(idParams, ...guardOptions(spec.access.delete))})`,
    )
  const head = spec.tag ? `routes(${q(prefix)}, { tag: ${q(spec.tag)} })` : `routes(${q(prefix)})`
  const usesT = OPERATIONS.some((op) => wanted(op) && op !== 'list' && op !== 'create')
  const routeSchemaNames = [
    Item,
    ...(wanted('create') ? [Create] : []),
    ...(wanted('update') ? [Update] : []),
  ]
  return {
    routes: `${head}\n${routeLines.join('\n')}`,
    service: `${helpers.join('\n')}\n|||${methods.join('\n')}`,
    schema,
    serviceImports: [...serviceImports, [`./${module.name}.schema`, serviceSchemaNames]],
    routeImports: [
      ['temenos', ['routes', ...(usesT ? ['t'] : [])]],
      ['temenos/schemas', wanted('list') ? ['listQuery', 'paginated'] : []],
      [`./${module.name}.schema`, routeSchemaNames],
      [`./${module.name}.service`, [service]],
    ],
  }
}

// ------------------------------------------------------------ editing the three files

function importWith(file: string, source: string, from: string, names: string[]): string {
  if (names.length === 0) return source
  // `type X` names are imported as values with the `type` modifier inline
  return addImport(file, source, from, names)
}

/** Puts `methods` into the object of `export const name = { ... }` and `helpers` above it. */
function editService(
  file: string,
  source: string,
  name: string,
  helpers: string,
  methods: string,
  keys: string[],
): string {
  const body = parseFile(file, source)
  let found: Node | undefined
  for (const statement of body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? (statement.declaration as Node | null)
        : statement
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const d of declaration.declarations as Node[]) {
      if ((d.id as Node).name === name && (d.init as Node | null)?.type === 'ObjectExpression')
        found = statement
    }
  }
  if (!found)
    throw new CliError(
      'CANNOT_EDIT',
      `${file}: there is no 'export const ${name} = { ... }'. Add the methods by hand.`,
    )
  const declaration = found.type === 'ExportNamedDeclaration' ? (found.declaration as Node) : found
  const object = ((declaration.declarations as Node[])[0] as Node).init as Node
  const props = object.properties as Node[]
  for (const p of props)
    if (keys.includes(keyOf(p) ?? ''))
      throw new CliError(
        'CANNOT_EDIT',
        `${file}: '${name}' already has '${keyOf(p)}'; rename or remove it first.`,
      )
  let inner: string
  if (props.length === 0) inner = `{\n${methods}\n}`
  else {
    const last = props.at(-1) as Node
    const after = source.slice(last.end).match(/^\s*,/)
    const end = last.end + (after ? after[0].length : 0)
    inner = `${source.slice(object.start, last.end)},${source.slice(last.end, end).replace(/^,/, '')}\n${methods}${source.slice(end, object.end)}`
  }
  const statementStart = found.start
  const placeholder =
    /^\/\/ Custom logic for .*already does list, view, create, update and delete\.\n/m
  const note = placeholder.test(source.slice(0, statementStart))
    ? '// The logic of this module, ejected from resource(): edit it freely.\n'
    : ''
  const head = source.slice(0, statementStart).replace(placeholder, '').replace(/\n*$/, '\n\n')
  return `${head}${helpers}\n\n${note}${source.slice(statementStart, object.start)}${inner}${source.slice(object.end)}`
}

interface Plan {
  module: string
  files: Map<string, string>
  notes: string[]
}

async function planModule(ctx: CommandContext, name: string): Promise<Plan> {
  const { root, srcDir } = ctx.project()
  const dir = join(srcDir, 'modules', name)
  const paths = {
    schema: join(dir, `${name}.schema.ts`),
    service: join(dir, `${name}.service.ts`),
    routes: join(dir, `${name}.routes.ts`),
  }
  for (const file of Object.values(paths))
    if (!existsSync(file))
      throw new CliError(
        'NO_MODULE',
        `there is no module '${name}' (${relative(ctx.cwd, file)} is missing).`,
      )
  const dbFile = join(srcDir, 'database', 'db.ts')
  if (!existsSync(dbFile))
    throw cannotEject(
      relative(ctx.cwd, paths.routes),
      `there is no ${relative(ctx.cwd, dbFile)} for the service to import`,
    )
  const rel = (p: string) => relative(ctx.cwd, p)
  const routesSource = await readFile(paths.routes, 'utf8')
  const spec = readResource(rel(paths.routes), routesSource)
  const table = await inspectApp<Table & Record<string, unknown>>(
    root,
    paths.schema,
    'table',
    spec.table,
  ).catch((e) => {
    if (e instanceof CliError && e.code === 'NO_TABLE')
      throw cannotEject(
        rel(paths.schema),
        `it must export the table '${spec.table}' (${e.message})`,
      )
    throw e
  })
  if (!table.primaryKey)
    throw cannotEject(rel(paths.schema), `the table '${spec.table}' has no primary key`)
  const camel = name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
  const dbImport = relative(dir, join(srcDir, 'database', 'db')).replaceAll('\\', '/')
  const pieces = build(
    spec,
    table,
    { name, camel },
    dbImport.startsWith('.') ? dbImport : `./${dbImport}`,
  )
  const Name = pascal(name)
  for (const symbol of [`${Name}Item`, `${Name}Create`, `${Name}Update`]) {
    if (declares(await readFile(paths.schema, 'utf8'), symbol))
      throw cannotEject(rel(paths.schema), `it already declares '${symbol}'`)
  }

  const files = new Map<string, string>()
  // schema
  let schema = await readFile(paths.schema, 'utf8')
  schema = addImport(rel(paths.schema), schema, '@temenosjs/drizzle', ['fromTable'])
  if (pieces.schema.includes('t.Intersect('))
    schema = addImport(rel(paths.schema), schema, 'temenos', ['t'])
  schema = `${schema.replace(/\n*$/, '')}\n\n// Ejected from resource(): the schemas it built from the table, now yours to edit.\n${pieces.schema}\n`
  files.set(paths.schema, schema)
  // service
  let service = await readFile(paths.service, 'utf8')
  const [helpers, methods] = pieces.service.split('|||') as [string, string]
  const keys = [...methods.matchAll(/^ {2}(?:async )?(\w+)\(/gm)].map((m) => m[1] as string)
  service = editService(
    rel(paths.service),
    service,
    `${camel}Service`,
    helpers,
    methods.replace(/\n$/, ''),
    keys,
  )
  service = importWith(rel(paths.service), service, '@sinclair/typebox', [])
  if (/\bStatic</.test(service))
    service = addImport(rel(paths.service), service, '@sinclair/typebox', ['type Static'])
  for (const [from, names] of pieces.serviceImports)
    service = importWith(rel(paths.service), service, from, names)
  files.set(paths.service, service)
  // routes
  let source = routesSource
  const rest = source.slice(spec.call.end)
  source = `${source.slice(0, spec.call.start)}${pieces.routes}${rest.startsWith('.') ? '\n  ' : ''}${rest}`
  source = removeImport(rel(paths.routes), source, '@temenosjs/drizzle', ['resource'])
  const stillUsed = new RegExp(`\\b${spec.table}\\b`).test(source.replace(/^import .*$/gm, ''))
  if (!stillUsed) source = removeImport(rel(paths.routes), source, `./${name}.schema`, [spec.table])
  for (const [from, names] of pieces.routeImports)
    source = importWith(rel(paths.routes), source, from, names)
  files.set(paths.routes, source)

  const notes: string[] = []
  if (spec.operations.length < OPERATIONS.length)
    notes.push(
      `Only ${spec.operations.join(', ')} were generated before, and only those are written now.`,
    )
  return { module: name, files, notes }
}

async function ejectModule(ctx: CommandContext, name: string) {
  const plan = await planModule(ctx, name)
  const rel = (p: string) => relative(ctx.cwd, p)
  ctx.print(`Eject ${name}: resource() becomes plain routes and a service.`)
  for (const file of plan.files.keys()) ctx.print(`  ${out.yellow('changes')} ${rel(file)}`)
  for (const n of plan.notes) ctx.print(note(n))
  let apply = ctx.yes
  if (!apply && ctx.interactive) apply = await ctx.ask.confirm('\nApply these changes?', false)
  const files = [...plan.files.keys()].map(rel)
  if (!apply) {
    ctx.print(
      `\n${out.yellow('Nothing was changed.')} Run it again with ${out.cyan('--yes')} to apply (your editor or git shows the diff).`,
    )
    return { module: name, applied: false, files, notes: plan.notes }
  }
  for (const [path, content] of plan.files) await writeFile(path, content)
  ctx.print(
    `\n${success(`Ejected ${name}. Check it with 'tmn doctor' and your tests; ${name} no longer uses resource().`)}`,
  )
  return { module: name, applied: true, files, notes: plan.notes }
}

// ------------------------------------------------------------ tmn eject templates

async function walk(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await walk(join(dir, entry.name), path)))
    else out.push(path)
  }
  return out.sort()
}

async function ejectTemplates(ctx: CommandContext) {
  const { root } = ctx.project()
  const from = join(templatesRoot(), 'gen')
  const to = join(root, 'templates', 'gen')
  const written: string[] = []
  const kept: string[] = []
  for (const file of await walk(from)) {
    const target = join(to, file)
    if (existsSync(target) && ctx.flags.force !== true) {
      kept.push(relative(root, target))
      continue
    }
    await mkdir(dirname(target), { recursive: true })
    await cp(join(from, file), target)
    written.push(relative(root, target))
  }
  ctx.print(
    success(
      `Copied ${written.length} template file${written.length === 1 ? '' : 's'} to templates/gen/.`,
    ),
  )
  if (kept.length) ctx.print(`Kept ${kept.length} that already exist (--force replaces them).`)
  ctx.print(
    "'tmn gen' now reads a file from templates/gen/ when there is one, and its own copy otherwise. Delete a file to go back to the default.",
  )
  return { written, kept }
}

export const ejectCommand: Command = {
  name: 'eject',
  summary: 'Turn a resource() module into plain routes + service, or copy the generator templates',
  usage: 'eject <module> [--yes] | eject templates [--force]',
  flags: { force: { type: 'boolean', description: 'templates: replace files that already exist' } },
  async run(ctx) {
    const what = ctx.args[0]
    if (!what)
      throw new CliError(
        'USAGE',
        'say what to eject: tmn eject <module>, or tmn eject templates.',
        2,
      )
    if (what === 'templates') return ejectTemplates(ctx)
    return ejectModule(ctx, what)
  },
}
