import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { DATABASE_URL, databaseReachable, GENERATED, read, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0
const stamp = Date.now().toString(36)
const created: string[] = []
const roles: string[] = []
const admin = () => new SQL(DATABASE_URL)

// the worker inherits this process's environment, and a variable set there wins over the app's .env
beforeAll(() => {
  delete process.env.DATABASE_URL
})

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
  if (!databaseReachable) return
  const sql = admin()
  for (const name of created) await sql.unsafe(`drop database if exists "${name}" with (force)`)
  for (const name of roles) await sql.unsafe(`drop role if exists "${name}"`)
  await sql.close()
})

const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const write = (dir: string, path: string, text: string) => writeFile(join(dir, path), text)

const SCHEMA_V1 = `import { integer, pgTable, text } from 'drizzle-orm/pg-core'
export const books = pgTable('books', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  title: text('title').notNull(),
  subtitle: text('subtitle'),
})
`
const SCHEMA_V2 = SCHEMA_V1.replace("  subtitle: text('subtitle'),\n", '')

/** A new app with a database, a `books` table, and (when asked) its own empty Postgres database. */
async function app(options: { live?: boolean } = {}) {
  const dir = await scaffold(`db-${stamp}-${++counter}`, ['--auth', 'none', '--queue', 'none'])
  await write(dir, 'src/database/schema.ts', SCHEMA_V1)
  if (options.live) {
    const name = `tmn_cli_${stamp}_${counter}`
    created.push(name)
    const sql = admin()
    await sql.unsafe(`create database "${name}"`)
    await sql.close()
    await write(dir, '.env', `DATABASE_URL=${DATABASE_URL.replace(/\/[^/]+$/, `/${name}`)}\n`)
  }
  return dir
}

describe('tmn db: a new app', () => {
  it('has the drizzle config, a seed file and drizzle-kit as a dev dependency', async () => {
    const dir = await app()
    expect(existsSync(join(dir, 'drizzle.config.ts'))).toBe(true)
    expect(existsSync(join(dir, 'src/database/seed.ts'))).toBe(true)
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(pkg.devDependencies['drizzle-kit']).toBeDefined()
    expect(pkg.dependencies['drizzle-kit']).toBeUndefined()
  })

  it('has no db commands without a database', async () => {
    const dir = await scaffold(`db-${stamp}-${++counter}`, [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    expect((await run(dir, 'db', 'generate')).error.code).toBe('NO_DB_CONFIG')
  })

  it('wants one of its subcommands', async () => {
    const dir = await app()
    const r = await tmn(['db', '--json'], { cwd: dir })
    expect(r.code).toBe(2)
    expect(JSON.parse(r.out).error.code).toBe('USAGE')
  })
})

describe('tmn db generate', () => {
  it('writes the migration for the schema, and nothing the second time', async () => {
    const dir = await app()
    const first = await run(dir, 'db', 'generate', '--name', 'create_books')
    expect(first.ok).toBe(true)
    expect(first.data.created).toHaveLength(1)
    expect(first.data.created[0]).toMatch(/src\/database\/migrations\/0000_create_books\.sql$/)
    expect(await read(dir, first.data.created[0])).toContain('CREATE TABLE "books"')
    const second = await run(dir, 'db', 'generate')
    expect(second.data.created).toEqual([])
  }, 60_000)

  it('warns about a statement that is risky on a live database', async () => {
    const dir = await app()
    await run(dir, 'db', 'generate')
    await write(dir, 'src/database/schema.ts', SCHEMA_V2)
    const r = await run(dir, 'db', 'generate')
    expect(r.data.created).toHaveLength(1)
    expect(r.data.warnings).toHaveLength(1)
    expect(r.data.warnings[0].problem).toContain('drops a column')
    const doctor = await run(dir, 'doctor', '--static')
    expect(doctor.data.checks.find((c: Json) => c.id === 'migrations')).toMatchObject({
      status: 'warn',
    })
  }, 60_000)

  it("refuses while a module's table is missing from src/database/schema.ts", async () => {
    const dir = await app()
    await mkdir(join(dir, 'src/modules/fines'), { recursive: true })
    await write(
      dir,
      'src/modules/fines/fines.schema.ts',
      "import { integer, pgTable } from 'drizzle-orm/pg-core'\nimport { t } from 'temenos'\nexport const fines = pgTable('fines', { id: integer('id').primaryKey() })\nexport const FineItem = t.Object({ id: t.Number() })\n",
    )
    const refused = await run(dir, 'db', 'generate')
    expect(refused.error.code).toBe('TABLE_NOT_EXPORTED')
    expect(refused.error.message).toContain("export { fines } from '../modules/fines/fines.schema'")
    const index = await read(dir, 'src/database/schema.ts')
    await write(
      dir,
      'src/database/schema.ts',
      `${index}export { fines } from '../modules/fines/fines.schema'\n`,
    )
    const r = await run(dir, 'db', 'generate')
    expect(await read(dir, r.data.created[0])).toContain('CREATE TABLE "fines"')
  }, 60_000)

  it('--custom makes an empty migration', async () => {
    const dir = await app()
    const r = await run(dir, 'db', 'generate', '--custom', '--name', 'backfill')
    expect(r.data.created[0]).toMatch(/0000_backfill\.sql$/)
  }, 60_000)
})

describe('the schema in another package (database in temenos.config.ts)', () => {
  it('tmn db generate and tmn doctor work in that folder', async () => {
    const dir = await app()
    await mkdir(join(dir, 'db'))
    await rename(join(dir, 'drizzle.config.ts'), join(dir, 'db/drizzle.config.ts'))
    await rename(join(dir, 'src/database/schema.ts'), join(dir, 'db/schema.ts'))
    await write(
      dir,
      'db/drizzle.config.ts',
      "import { defineConfig } from 'drizzle-kit'\nexport default defineConfig({ dialect: 'postgresql', schema: './schema.ts', out: './migrations' })\n",
    )
    // the CLI loads temenos.config.ts once per process (the tests run it in this one): set it first
    const config = await read(dir, 'temenos.config.ts')
    await write(dir, 'temenos.config.ts', config.replace('({', "({\n  database: './db',"))
    const generated = await run(dir, 'db', 'generate', '--name', 'create_books')
    expect(generated.data.created[0]).toMatch(/^db\/migrations\/0000_create_books\.sql$/)
    const doctor = await run(dir, 'doctor', '--static')
    expect(doctor.data.checks.find((c: Json) => c.id === 'database').status).toBe('ok')
    expect(doctor.data.checks.find((c: Json) => c.id === 'migrations')).toMatchObject({
      status: 'ok',
      message: '1 migration',
    })
  }, 60_000)
})

describe.skipIf(!databaseReachable)('tmn db migrate and seed (real Postgres)', () => {
  const tables = async (dir: string) => {
    const sql = new SQL((await read(dir, '.env')).trim().replace('DATABASE_URL=', ''))
    const rows = await sql.unsafe(
      "select table_name from information_schema.tables where table_schema='public'",
    )
    await sql.close()
    return rows.map((r: Json) => r.table_name)
  }

  it('says there is nothing to migrate before generate', async () => {
    const dir = await app({ live: true })
    expect((await run(dir, 'db', 'migrate')).error.code).toBe('NO_MIGRATIONS')
  }, 60_000)

  it('applies the migrations once, and doctor sees them pending then applied', async () => {
    const dir = await app({ live: true })
    await run(dir, 'db', 'generate')
    const pending = await run(dir, 'doctor')
    expect(pending.data.checks.find((c: Json) => c.id === 'migrations').message).toContain(
      'not applied yet',
    )
    const first = await run(dir, 'db', 'migrate')
    expect(first.data).toEqual({ total: 1, applied: 1 })
    expect(await tables(dir)).toContain('books')
    expect((await run(dir, 'db', 'migrate')).data).toEqual({ total: 1, applied: 0 })
    const done = await run(dir, 'doctor')
    expect(done.data.checks.find((c: Json) => c.id === 'migrations').message).toContain(
      'all applied',
    )
  }, 90_000)

  it('judges the applied migrations from the catalog when the app user may not read the migrations table', async () => {
    const dir = await app({ live: true })
    await run(dir, 'db', 'generate')
    await run(dir, 'db', 'migrate')
    // an app user with rights on the tables but none on Drizzle's bookkeeping schema, as a
    // least-privilege setup has
    const role = `tmn_app_${stamp}_${counter}`
    const owner = (await read(dir, '.env')).trim().replace('DATABASE_URL=', '')
    const sql = new SQL(owner)
    await sql.unsafe(`create role "${role}" login password 'app'`)
    await sql.unsafe(
      `grant select, insert, update, delete on all tables in schema public to "${role}"`,
    )
    await sql.close()
    roles.push(role)
    const appUrl = owner.replace('temenos:temenos@', `${role}:app@`)
    await write(dir, '.env', `DATABASE_URL=${appUrl}\n`)
    const check = async () => {
      const doctor = await run(dir, 'doctor')
      return (doctor.data ?? doctor.error.details).checks.find((c: Json) => c.id === 'migrations')
    }
    const applied = await check()
    expect(applied.status).toBe('ok')
    expect(applied.message).toContain('1 migration, all applied')
    expect(applied.message).toContain('judged from the tables and columns')
    expect(applied.message).toContain('MIGRATION_DATABASE_URL')

    // a new migration not applied yet: its dropped column still exists
    await write(dir, 'src/database/schema.ts', SCHEMA_V2)
    await write(dir, '.env', `DATABASE_URL=${owner}\n`)
    await run(dir, 'db', 'generate')
    await write(dir, '.env', `DATABASE_URL=${appUrl}\n`)
    const pending = await check()
    expect(pending.status).toBe('warn')
    expect(pending.message).toContain('1 risky statement in pending migrations (judged')
    expect(pending.message).toContain('drops a column')

    // migrating as the app user is refused with the fix; with MIGRATION_DATABASE_URL it works
    const refused = await run(dir, 'db', 'migrate')
    expect(refused.error.message).toContain('MIGRATION_DATABASE_URL')
    await write(dir, '.env', `DATABASE_URL=${appUrl}\nMIGRATION_DATABASE_URL=${owner}\n`)
    expect((await run(dir, 'db', 'migrate')).data).toEqual({ total: 2, applied: 1 })
    const exact = await check()
    expect(exact).toMatchObject({ status: 'ok', message: '2 migrations, all applied' })
    // and judged from the catalog again, the drop is seen as applied
    await write(dir, '.env', `DATABASE_URL=${appUrl}\n`)
    expect((await check()).message).toContain('2 migrations, all applied (judged')
  }, 120_000)

  it('runs the exported seeds, and reports the one that fails', async () => {
    const dir = await app({ live: true })
    await run(dir, 'db', 'generate')
    await run(dir, 'db', 'migrate')
    await write(
      dir,
      'src/database/seed.ts',
      `import { defineSeed } from '@temenosjs/drizzle'
import { books } from './schema'
import { db } from './db'
export const seedBooks = defineSeed('books', async () => {
  const have = await db.select().from(books)
  if (have.length === 0) await db.insert(books).values([{ title: 'Dune' }])
})
export const second = defineSeed('second', async () => {})
`,
    )
    const r = await run(dir, 'db', 'seed')
    expect(r.data.ran).toEqual(['books', 'second'])
    expect((await run(dir, 'db', 'seed')).data.ran).toEqual(['books', 'second'])
    const sql = new SQL((await read(dir, '.env')).trim().replace('DATABASE_URL=', ''))
    expect(await sql.unsafe('select count(*)::int as n from books')).toEqual([{ n: 1 }])
    await sql.close()
    await write(
      dir,
      'src/database/seed.ts',
      `import { defineSeed } from '@temenosjs/drizzle'
export const ok = defineSeed('fine', async () => {})
export const bad = defineSeed('broken', async () => { throw new Error('no genre table') })
`,
    )
    const failed = await run(dir, 'db', 'seed')
    expect(failed.error.code).toBe('SEED_FAILED')
    expect(failed.error.message).toContain("seed 'broken' failed: no genre table")
    expect(failed.error.details.ran).toEqual(['fine'])
  }, 120_000)

  it('says when DATABASE_URL is missing or the seed file is gone', async () => {
    const dir = await app()
    await run(dir, 'db', 'generate')
    expect((await run(dir, 'db', 'migrate')).error.code).toBe('NO_DATABASE_URL')
    await rm(join(dir, 'src/database/seed.ts'))
    expect((await run(dir, 'db', 'seed')).error.code).toBe('NO_SEED')
  }, 60_000)
})

describe('tmn db studio', () => {
  it('needs a Postgres driver package and says which', async () => {
    const dir = await app()
    const r = await run(dir, 'db', 'studio')
    expect(r.error.code).toBe(r.error.code === 'USAGE' ? 'USAGE' : 'MISSING_DRIVER')
    const human = await tmn(['db', 'studio'], { cwd: dir })
    expect(human.err).toContain('MISSING_DRIVER')
    expect(human.err).toContain('bun add -d pg')
  })
})
