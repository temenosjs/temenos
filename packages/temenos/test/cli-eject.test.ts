import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import {
  DATABASE_URL,
  databaseReachable,
  GENERATED,
  read,
  scaffold,
  tmn,
  typecheck,
} from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0
const stamp = Date.now().toString(36)
const created: string[] = []

beforeAll(() => {
  delete process.env.DATABASE_URL // the app's own .env decides which database it uses
})

afterAll(async () => {
  if (!process.env.KEEP) await rm(GENERATED, { recursive: true, force: true })
  if (!databaseReachable) return
  const sql = new SQL(DATABASE_URL)
  for (const name of created) await sql.unsafe(`drop database if exists "${name}" with (force)`)
  await sql.close()
})

const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const write = (dir: string, path: string, text: string) => writeFile(join(dir, path), text)

const SCHEMA = `import { softDelete, timestamps, version } from '@temenosjs/drizzle/columns'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'

export const loans = pgTable('loans', {
  id: serial('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  title: text('title').notNull(),
  status: text('status').notNull().default('open'),
  secret: text('secret'),
  ...timestamps(),
  ...softDelete(),
  ...version(),
})
`
const ROUTES = `import { resource } from '@temenosjs/drizzle'
import { t } from 'temenos'
import { loans } from './loans.schema'

export const loansRoutes = resource(loans, {
  prefix: '/loans',
  hide: ['secret'],
  filter: ['status'],
  sort: ['title', 'createdAt'],
  search: ['title'],
  access: { list: { owner: 'ownerId' }, view: { owner: 'ownerId' }, create: 'auth', update: { owner: 'ownerId' }, delete: 'admin' },
}).post('/:id/close', ({ params }) => ({ closed: params.id }), { params: t.Object({ id: t.Numeric() }) })
`
// the same checks run before and after the eject: the ejected code must behave like resource()
const BEHAVIOUR = `import { beforeEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { db } from '../../database/db'
import { app } from '../../app'
import { loans } from './loans.schema'

const mine = () => testApp(app).as('u1')
const other = () => testApp(app).as('u2')
const admin = () => testApp(app).as({ id: 'boss', role: 'admin' } as never)

beforeEach(async () => {
  await db.delete(loans)
  await db.insert(loans).values([
    { ownerId: 'u1', title: 'Dune', status: 'open', secret: 'x' },
    { ownerId: 'u1', title: 'Emma', status: 'closed' },
    { ownerId: 'u2', title: 'Ulysses' },
  ])
})

it('lists only the user\\'s rows, with filter, sort and search, and without hidden columns', async () => {
  const all = (await mine().loans.get({ query: {} })).data as any
  expect(all.meta).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 })
  expect(all.data[0].secret).toBeUndefined()
  const open = (await mine().loans.get({ query: { filter: { status: 'open' } } as never })).data as any
  expect(open.data.map((r: any) => r.title)).toEqual(['Dune'])
  const sorted = (await mine().loans.get({ query: { sort: '-title' } })).data as any
  expect(sorted.data.map((r: any) => r.title)).toEqual(['Emma', 'Dune'])
  const found = (await mine().loans.get({ query: { search: 'emm' } })).data as any
  expect(found.data.map((r: any) => r.title)).toEqual(['Emma'])
  expect((await testApp(app).request('/loans')).status).toBe(401)
})

it('views a row only for its owner', async () => {
  const [row] = await db.select().from(loans)
  expect((await mine().loans({ id: row?.id as number }).get()).status).toBe(200)
  expect((await other().loans({ id: row?.id as number }).get()).status).toBe(403)
  expect((await mine().loans({ id: 99999 }).get()).status).toBe(404)
})

it('creates with 201 for the logged-in user, never taking the owner from the body', async () => {
  const made = await mine().loans.post({ title: 'Orlando', ownerId: 'u2' } as never)
  expect(made.status).toBe(201)
  expect(made.data).toMatchObject({ title: 'Orlando', status: 'open', version: 1 })
  const [stored] = await db.select().from(loans).where(eq(loans.title, 'Orlando'))
  expect(stored?.ownerId).toBe('u1')
})

it('updates for the owner and raises the version', async () => {
  const [row] = await db.select().from(loans).where(eq(loans.title, 'Dune'))
  const id = row?.id as number
  const changed = await mine().loans({ id }).patch({ title: 'Dune II', version: 1 })
  expect(changed.status).toBe(200)
  expect(changed.data).toMatchObject({ title: 'Dune II', version: 2 })
  // an edit from the copy read before that change is refused
  const stale = await mine().loans({ id }).patch({ title: 'Dune (old copy)', version: 1 })
  expect(stale.status).toBe(409)
  expect((await other().loans({ id }).patch({ title: 'x', version: 2 })).status).toBe(403)
})

it('deletes softly, and only for an admin', async () => {
  const [row] = await db.select().from(loans).where(eq(loans.title, 'Dune'))
  expect((await mine().loans({ id: row?.id as number }).delete()).status).toBe(403)
  expect((await admin().loans({ id: row?.id as number }).delete()).status).toBe(204)
  expect(((await mine().loans.get({ query: {} })).data as any).meta.total).toBe(1)
  const [gone] = await db.select().from(loans).where(eq(loans.id, row?.id as number))
  expect(gone?.deletedAt).toBeInstanceOf(Date)
})

it('keeps the routes written after resource()', async () => {
  const closed = await mine().loans({ id: 7 }).close.post()
  expect(closed.data).toEqual({ closed: 7 })
})
`.replace('import { db }', "import { eq } from 'drizzle-orm'\nimport { db }")

const READ_ONLY = `import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from '../../app'

it('lists for a logged-in user and has no write routes', async () => {
  const t = testApp(app).as('u1')
  expect((await t.loans.get({ query: {} })).status).toBe(200)
  expect((await testApp(app).request('/loans', { method: 'POST' })).status).toBe(404)
})
`

// with `audit: true` the ejected writes must still be recorded, hidden columns included
const AUDITED = BEHAVIOUR.replace(
  'import { app }',
  "import { audit, runWithContext } from 'temenos'\nimport { app }",
).concat(`
it('records every write in the audit log', async () => {
  const made = await mine().loans.post({ title: 'Persuasion' })
  const id = (made.data as any).id
  await mine().loans({ id }).patch({ title: 'Persuasion II', version: 1 })
  await admin().loans({ id }).delete()
  const { data } = await runWithContext(app, () => audit.list({ target: { type: 'loans', id } }))
  expect(data.map((e) => [e.action, e.actorId])).toEqual([
    ['loans.deleted', 'boss'],
    ['loans.updated', 'u1'],
    ['loans.created', 'u1'],
  ])
  expect(data[1]?.changes).toEqual({ title: { from: 'Persuasion', to: 'Persuasion II' } })
  expect(Object.keys(data[0]?.changes ?? {})).toEqual(['deletedAt'])
})
`)

async function library(operations = false, audited = false) {
  const dir = await scaffold(`eject-${stamp}-${++counter}`, ['--auth', 'none', '--queue', 'none'])
  const name = `tmn_eject_${stamp}_${counter}`
  created.push(name)
  const sql = new SQL(DATABASE_URL)
  await sql.unsafe(`create database "${name}"`)
  await sql.close()
  await write(dir, '.env', `DATABASE_URL=${DATABASE_URL.replace(/\/[^/]+$/, `/${name}`)}\n`)
  await run(dir, 'gen', 'resource', 'loans')
  await write(dir, 'src/modules/loans/loans.schema.ts', SCHEMA)
  await write(
    dir,
    'src/modules/loans/loans.routes.ts',
    operations
      ? ROUTES.replace(
          "delete: 'admin' }",
          "delete: 'admin' },\n  operations: ['list', 'view']",
        ).replace('.post(', '.get(')
      : audited
        ? ROUTES.replace("hide: ['secret'],", "hide: ['secret'],\n  audit: true,")
        : ROUTES,
  )
  await write(
    dir,
    'src/modules/loans/loans.test.ts',
    operations ? READ_ONLY : audited ? AUDITED : BEHAVIOUR,
  )
  if (audited) {
    const schema = await read(dir, 'src/database/schema.ts')
    await write(
      dir,
      'src/database/schema.ts',
      `import { auditTable } from '@temenosjs/drizzle'\n${schema}\nexport const auditLog = auditTable()\n`,
    )
    const main = await read(dir, 'src/app.ts')
    const wired = main.replace('drizzle(db)', 'drizzle(db, { audit: auditLog })')
    expect(wired).not.toBe(main)
    await write(dir, 'src/app.ts', `import { auditLog } from './database/schema'\n${wired}`)
  }
  await run(dir, 'db', 'generate')
  await run(dir, 'db', 'migrate')
  return dir
}

describe.skipIf(!databaseReachable)('tmn eject <module> (real Postgres)', () => {
  it('turns resource() into plain routes and a service that behave the same', async () => {
    const dir = await library()
    const before = await run(dir, 'test')
    expect(before.ok).toBe(true)

    // a preview first: nothing changes without --yes
    const routesBefore = await read(dir, 'src/modules/loans/loans.routes.ts')
    const preview = await run(dir, 'eject', 'loans')
    expect(preview.data.applied).toBe(false)
    expect(await read(dir, 'src/modules/loans/loans.routes.ts')).toBe(routesBefore)

    const done = await run(dir, 'eject', 'loans', '--yes')
    expect(done.data).toMatchObject({ module: 'loans', applied: true })
    const routes = await read(dir, 'src/modules/loans/loans.routes.ts')
    expect(routes).not.toContain('resource(')
    expect(routes).toContain("routes('/loans')")
    expect(routes).toContain(".post('/:id/close'") // written after resource(): kept
    const service = await read(dir, 'src/modules/loans/loans.service.ts')
    expect(service).toContain('export const loansService = {')
    expect(service).toContain('updateVersioned(loans')
    expect(service).toContain('deletedAt: new Date()')
    expect(await read(dir, 'src/modules/loans/loans.schema.ts')).toContain(
      "export const LoansItem = fromTable(loans, { omit: ['secret'] })",
    )

    const after = await run(dir, 'test')
    expect(after.ok).toBe(true)
    const checked = await typecheck(dir)
    expect(checked.text.trim()).toBe('')
    // nothing in the module rules is broken by the rewrite
    expect((await run(dir, 'doctor', '--static')).ok).toBe(true)
  }, 180_000)

  it('keeps the audit log of an audited resource', async () => {
    const dir = await library(false, true)
    expect(await run(dir, 'test')).toMatchObject({ ok: true })
    expect(await run(dir, 'eject', 'loans', '--yes')).toMatchObject({ ok: true })
    const service = await read(dir, 'src/modules/loans/loans.service.ts')
    expect(service).toContain('insertAudited(loans')
    expect(service).toContain('deleteAudited(loans')
    expect(service).toContain("{ audit: true, hide: ['secret'] }")
    expect(await run(dir, 'test')).toMatchObject({ ok: true })
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 180_000)

  it('writes only the operations the resource had', async () => {
    const dir = await library(true)
    await run(dir, 'eject', 'loans', '--yes')
    const routes = await read(dir, 'src/modules/loans/loans.routes.ts')
    expect(routes).toContain(".get('/'")
    expect(routes).not.toContain('.patch(')
    expect(routes).not.toContain('.delete(')
    expect(await read(dir, 'src/modules/loans/loans.service.ts')).not.toContain('async update(')
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 120_000)

  it('refuses what it cannot rewrite safely, and changes nothing', async () => {
    const dir = await library()
    const plain = await scaffold(`eject-${stamp}-${++counter}`, [
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    await run(plain, 'gen', 'module', 'books')
    expect((await run(plain, 'eject', 'books', '--yes')).error.code).toBe('NOT_A_RESOURCE')
    expect((await run(plain, 'eject', 'nothing', '--yes')).error.code).toBe('NO_MODULE')
    const routes = await read(dir, 'src/modules/loans/loans.routes.ts')
    const dynamic = routes
      .replace("hide: ['secret']", 'hide: HIDDEN')
      .replace('export const', "const HIDDEN = ['secret']\nexport const")
    await write(dir, 'src/modules/loans/loans.routes.ts', dynamic)
    const refused = await run(dir, 'eject', 'loans', '--yes')
    expect(refused.error.code).toBe('CANNOT_EJECT')
    expect(await read(dir, 'src/modules/loans/loans.routes.ts')).toBe(dynamic)
  }, 120_000)
})

describe('tmn eject templates', () => {
  it('copies the generator templates, and tmn gen then uses the project copy', async () => {
    const dir = await scaffold(`eject-${stamp}-${++counter}`, [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const r = await run(dir, 'eject', 'templates')
    expect(r.data.written).toContain('templates/gen/module/module.service.ts')
    expect(existsSync(join(dir, 'templates/gen/guard/guard.ts'))).toBe(true)
    // edit one, and the next module has it
    const file = 'templates/gen/module/module.service.ts'
    await write(dir, file, `// house style\n${await read(dir, file)}`)
    await run(dir, 'gen', 'module', 'fines')
    expect(await read(dir, 'src/modules/fines/fines.service.ts')).toStartWith('// house style')
    // a second run keeps edited files, --force replaces them
    const again = await run(dir, 'eject', 'templates')
    expect(again.data.written).toEqual([])
    expect(again.data.kept.length).toBeGreaterThan(5)
    await run(dir, 'eject', 'templates', '--force')
    expect(await read(dir, file)).not.toContain('house style')
  }, 60_000)

  it('wants to know what to eject', async () => {
    const dir = await scaffold(`eject-${stamp}-${++counter}`, [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const r = await tmn(['eject', '--json'], { cwd: dir })
    expect(r.code).toBe(2)
  })
})
