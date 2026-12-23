import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQL } from 'bun'
import { readDialect } from '../src/cli/dialect'
import { scanMigrations } from '../src/cli/inspect/migrations'
import { exec, GENERATED, REPO, read, scaffold, tmn, typecheck } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'temenos-databases-'))
  await mkdir(GENERATED, { recursive: true })
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(GENERATED, { recursive: true, force: true })
})

const run = (argv: string[], cwd = GENERATED) => tmn(argv, { cwd })
const data = (r: { out: string }) => JSON.parse(r.out).data as Json
const app = (name: string) => join(GENERATED, name)

describe('tmn new --database mysql|sqlite', () => {
  it.each([
    ['mysql', '@temenosjs/drizzle/mysql', "dialect: 'mysql'", 'drizzle-orm/mysql2'],
    ['sqlite', '@temenosjs/drizzle/sqlite', "dialect: 'sqlite'", 'drizzle-orm/bun-sqlite'],
  ])(
    '%s: the plugin, the client, drizzle-kit and the environment follow the database',
    async (db, plugin, kit, client) => {
      const dir = await scaffold(`${db}-app`, ['--database', db, '--auth', 'none'])
      const source = await read(dir, 'src/app.ts')
      expect(source).toContain(`from '${plugin}'`)
      expect(source).not.toContain('pgBoss') // pg-boss is Postgres only, so the default queue is none
      expect(await read(dir, 'src/database/db.ts')).toContain(client)
      expect(await read(dir, 'drizzle.config.ts')).toContain(kit)
      expect(readDialect(dir)).toBe(db as 'mysql' | 'sqlite')
      const pkg = JSON.parse(await read(dir, 'package.json'))
      expect(Object.keys(pkg.dependencies)).toContain('@temenosjs/drizzle')
      expect('mysql2' in pkg.dependencies).toBe(db === 'mysql')
      expect(await read(dir, '.env.example')).toContain(
        db === 'mysql' ? 'DATABASE_URL=mysql://' : 'DATABASE_URL=file:./',
      )
      expect(await read(dir, 'src/config/env.ts')).toContain('DATABASE_URL')
      expect(await Bun.file(join(dir, 'src/database/migrations/.gitkeep')).exists()).toBe(true)
    },
  )

  it.each(['mysql', 'sqlite'])(
    '%s with Better Auth: the tables are made for that database',
    async (db) => {
      const dir = await scaffold(`${db}-auth`, ['--database', db, '--auth', 'better-auth'])
      const schema = await read(dir, 'src/auth/schema.ts')
      expect(schema).toContain(
        db === 'mysql' ? 'drizzle-orm/mysql-core' : 'drizzle-orm/sqlite-core',
      )
      expect(schema).not.toContain('pg-core')
      expect(await read(dir, 'src/auth/auth.ts')).toContain(`provider: '${db}'`)
    },
  )

  it.each(['mysql', 'sqlite'])('%s refuses pg-boss and says why', async (db) => {
    const r = await run([
      'new',
      `${db}-boss`,
      '--database',
      db,
      '--queue',
      'pg-boss',
      '--no-git',
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(r.out + r.err).toContain('works on Postgres only')
    expect(await Bun.file(join(app(`${db}-boss`), 'package.json')).exists()).toBe(false)
  })

  it('accepts bullmq on mysql, and offers no pg-boss when asking', async () => {
    const dir = await scaffold('my-bull', [
      '--database',
      'mysql',
      '--queue',
      'bullmq',
      '--auth',
      'none',
    ])
    expect(await read(dir, 'src/app.ts')).toContain('bullmq()')
    // database, auth, queue, cache, mail, validation, docs
    const prompted = await tmn(['new', 'my-prompt', '--no-git'], {
      cwd: GENERATED,
      tty: true,
      input: ['2', 'none', '', '', '', '', 'n'],
    })
    expect(prompted.code, prompted.err).toBe(0)
    expect(prompted.err).toContain('mysql or mariadb')
    const queue = prompted.err.slice(prompted.err.indexOf('Background jobs?'))
    expect(queue.slice(0, queue.indexOf('Cache?'))).not.toContain('pg-boss')
    expect(await read(app('my-prompt'), 'src/app.ts')).not.toContain('pgBoss')
  })
})

describe('tmn add and tmn gen follow the database', () => {
  it('add drizzle --database sqlite wires the sqlite entry point; better-auth then gets sqlite tables; pg-boss is refused', async () => {
    const dir = await scaffold('grow', ['--database', 'none', '--auth', 'none', '--queue', 'none'])
    const added = await run(
      ['add', 'drizzle', '--database', 'sqlite', '--yes', '--no-install', '--json'],
      dir,
    )
    expect(added.code, added.out + added.err).toBe(0)
    expect(await read(dir, 'src/app.ts')).toContain("from '@temenosjs/drizzle/sqlite'")
    expect(await read(dir, '.env.example')).toContain('DATABASE_URL=file:./grow.db')
    expect(readDialect(dir)).toBe('sqlite')
    const auth = await run(['add', 'better-auth', '--yes', '--no-install', '--json'], dir)
    expect(auth.code, auth.out + auth.err).toBe(0)
    expect(await read(dir, 'src/auth/schema.ts')).toContain('sqlite-core')
    const boss = await run(['add', 'pg-boss', '--yes', '--no-install', '--json'], dir)
    expect(boss.code).not.toBe(0)
    expect(boss.out + boss.err).toContain('Postgres')
    // and it comes back out cleanly
    const removed = await run(['remove', 'better-auth', '--yes', '--no-install', '--json'], dir)
    expect(removed.code, removed.out + removed.err).toBe(0)
    const dropped = await run(['remove', 'drizzle', '--yes', '--no-install', '--json'], dir)
    expect(dropped.code, dropped.out + dropped.err).toBe(0)
    expect(await read(dir, 'src/app.ts')).not.toContain('drizzle')
  })

  it('--database is only for drizzle, and must be a known database', async () => {
    const dir = app('grow')
    const bad = await run(
      ['add', 'drizzle', '--database', 'oracle', '--yes', '--no-install', '--json'],
      dir,
    )
    expect(bad.code).toBe(2)
    const wrong = await run(
      ['add', 'jwt', '--database', 'mysql', '--yes', '--no-install', '--json'],
      dir,
    )
    expect(wrong.code).toBe(2)
  })

  it.each([
    ['mysql', 'mysqlTable', '@temenosjs/drizzle/mysql'],
    ['sqlite', 'sqliteTable', '@temenosjs/drizzle/sqlite'],
  ])(
    "gen resource on a %s app writes that database's table and import",
    async (db, table, plugin) => {
      const dir = app(`${db}-app`)
      const r = await run(['gen', 'resource', 'books', '--json'], dir)
      expect(r.code, r.out + r.err).toBe(0)
      expect(await read(dir, 'src/modules/books/books.schema.ts')).toContain(table)
      expect(await read(dir, 'src/modules/books/books.routes.ts')).toContain(`from '${plugin}'`)
    },
  )
})

describe('migration warnings follow the database', () => {
  const sql = async (name: string, text: string) => {
    const dir = await mkdtemp(join(root, 'mig-'))
    await writeFile(join(dir, name), text)
    return dir
  }

  it('mysql: a MODIFY COLUMN is flagged, a plain index is not', async () => {
    const dir = await sql(
      '0001.sql',
      'ALTER TABLE `books` MODIFY COLUMN `title` varchar(10);\nCREATE INDEX `i` ON `books` (`title`);\n',
    )
    const found = await scanMigrations(dir, 'mysql')
    expect(found.map((w) => w.problem)).toEqual([expect.stringContaining('changes a column')])
    // the same index is a problem on Postgres, where it blocks writes
    expect((await scanMigrations(dir, 'postgres')).map((w) => w.problem).join()).toContain(
      'CONCURRENTLY',
    )
  })

  it('postgres: an index on a table the same migration creates is not flagged', async () => {
    const dir = await sql(
      '0001.sql',
      [
        'CREATE TABLE "outbox_events" ("id" text PRIMARY KEY);',
        'CREATE INDEX "outbox_due_idx" ON "outbox_events" USING btree ("id");',
        'CREATE INDEX "books_title_idx" ON "books" USING btree ("title");',
      ].join('\n'),
    )
    const found = await scanMigrations(dir, 'postgres')
    expect(found.map((w) => w.line)).toEqual([3])
  })

  it('sqlite: a table rebuild is one warning, and its DROP TABLE is not a second one', async () => {
    const dir = await sql(
      '0001.sql',
      [
        'PRAGMA foreign_keys=OFF;',
        'CREATE TABLE `__new_books` (`id` integer);',
        'INSERT INTO `__new_books`(`id`) SELECT `id` FROM `books`;',
        'DROP TABLE `books`;',
        'ALTER TABLE `__new_books` RENAME TO `books`;',
        'PRAGMA foreign_keys=ON;',
      ].join('\n'),
    )
    const found = await scanMigrations(dir, 'sqlite')
    expect(found.map((w) => w.problem)).toEqual([expect.stringContaining('rebuilds the table')])
    const real = await sql('0002.sql', 'DROP TABLE `old`;\n')
    expect((await scanMigrations(real, 'sqlite')).map((w) => w.problem)).toEqual([
      expect.stringContaining('drops a table'),
    ])
  })
})

describe('tmn doctor explains what differs on the database', () => {
  const doctor = async (dir: string) => {
    const r = await run(['doctor', '--static', '--json'], dir)
    const body = JSON.parse(r.out)
    const checks = (body.data?.checks ?? body.error?.details?.checks) as Json[]
    return checks.find((c) => c.id === 'database') as { status: string; message: string }
  }

  it('sqlite: no cron lock is a warning only once the code uses cron()', async () => {
    const dir = app('sqlite-app')
    const quiet = await doctor(dir)
    expect(quiet.status).toBe('warn') // no queue: background jobs are in memory
    expect(quiet.message).toContain('queue: none')
    expect(quiet.message).toContain(
      'no lock shared between processes (your code has no cron() yet)',
    )
    expect(quiet.message).toContain('SQLITE_BUSY')
    await writeFile(
      join(dir, 'src/modules/books/books.service.ts'),
      "import { cron } from 'temenos'\nexport const nightly = cron('nightly', '0 2 * * *', async () => {})\n",
    )
    expect((await doctor(dir)).message).toContain('every instance runs every cron job')
  })

  it('mysql: cron uses GET_LOCK, and pg-boss in package.json is an error', async () => {
    const dir = app('mysql-app')
    expect((await doctor(dir)).message).toContain('GET_LOCK')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    pkg.dependencies['@temenosjs/pg-boss'] = '^0'
    await writeFile(join(dir, 'package.json'), JSON.stringify(pkg))
    const bad = await doctor(dir)
    expect(bad.status).toBe('error')
    expect(bad.message).toContain('cannot run on MySQL')
  })

  it('bullmq makes the queue durable', async () => {
    const check = await doctor(app('my-bull'))
    expect(check.status).toBe('ok')
    expect(check.message).toContain('bullmq (Redis), durable')
  })

  it('an app with no database has no database check to answer', async () => {
    const dir = await scaffold('no-db', ['--database', 'none', '--auth', 'none', '--queue', 'none'])
    expect((await doctor(dir)).status).toBe('skipped')
  })
})

describe('a sqlite app grown through the CLI runs', () => {
  it('new → gen resource → db generate → db migrate → typecheck → test → doctor', async () => {
    const dir = await scaffold('sqlite-live', ['--database', 'sqlite', '--auth', 'none', '--yes'])
    const dbFile = join(dir, 'live.db')
    await writeFile(join(dir, '.env'), `DATABASE_URL=file:${dbFile}\n`)
    // other test files leave DATABASE_URL set, and a real variable beats .env
    const before = process.env.DATABASE_URL
    process.env.DATABASE_URL = `file:${dbFile}`
    onTestFinished(() => {
      if (before === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = before
    })
    const step = async (...args: string[]) => {
      const r = await tmn([...args, '--json'], { cwd: dir })
      const body = JSON.parse(r.out) as Json
      expect(body, `tmn ${args.join(' ')}: ${r.out}${r.err}`).toMatchObject({ ok: true })
      return body.data as Json
    }
    await step('gen', 'resource', 'books')
    await step('db', 'generate', '--name', 'init')
    const migrated = await step('db', 'migrate')
    expect(migrated.applied).toBe(1)
    expect((await step('db', 'migrate')).applied).toBe(0)

    await writeFile(
      join(dir, 'test/books.test.ts'),
      `import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'

process.env.DATABASE_URL = 'file:${dbFile}'
const { app } = await import('../src/app')

it('creates a book and lists it', async () => {
  const t = testApp(app)
  const me = t.as({ id: 'u1', role: 'admin' } as never)
  const made = await me.books.post({ name: 'Dune' })
  expect(made.status).toBe(201)
  const list = await me.books.get({ query: {} })
  expect((list.data as { data: { name: string }[] }).data.map((b) => b.name)).toEqual(['Dune'])
  await t.stop()
})
`,
    )
    const checked = await typecheck(dir)
    expect(checked.text.trim()).toBe('')
    const tests = await exec(['bun', 'test'], dir)
    expect(tests.code, tests.text).toBe(0)
    expect(tests.text).toMatch(/\d+ pass/)
    const doctor = await step('doctor')
    expect(doctor.checks.filter((c: Json) => c.status === 'error' || c.status === 'fail')).toEqual(
      [],
    )
  })
})

describe('an app with API keys on sqlite runs', () => {
  it('add api-keys → db generate → db migrate → a created key logs a caller in, a revoked one does not', async () => {
    const dir = await scaffold('keys-live', ['--database', 'sqlite', '--auth', 'none', '--yes'])
    const dbFile = join(dir, 'keys.db')
    await writeFile(join(dir, '.env'), `DATABASE_URL=file:${dbFile}\n`)
    const before = process.env.DATABASE_URL
    process.env.DATABASE_URL = `file:${dbFile}`
    onTestFinished(() => {
      if (before === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = before
    })
    const step = async (...args: string[]) => {
      const r = await tmn([...args, '--json'], { cwd: dir })
      expect(JSON.parse(r.out), `tmn ${args.join(' ')}: ${r.out}${r.err}`).toMatchObject({
        ok: true,
      })
    }
    await step('add', 'api-keys', '--yes', '--no-install')
    await step('gen', 'module', 'loans')
    await step('db', 'generate', '--name', 'init')
    await step('db', 'migrate')
    await writeFile(
      join(dir, 'test/keys.test.ts'),
      `import { expect, it } from 'bun:test'

process.env.DATABASE_URL = 'file:${dbFile}'
const { app } = await import('../src/app')
const { createApiKey, revokeApiKey } = await import('../src/auth/api-keys')

const call = (key?: string) =>
  app.handle(new Request('http://localhost/loans', { headers: key ? { 'x-api-key': key } : {} }))

it('a key made by createApiKey logs a caller in until it is revoked', async () => {
  expect((await call()).status).toBe(401)
  const { id, key } = await createApiKey({ userId: 'svc-1', name: 'nightly', role: 'admin' })
  expect((await call(key)).status).not.toBe(401)
  await revokeApiKey(id)
  expect((await call(key)).status).toBe(401)
  const expired = await createApiKey({ userId: 'svc-1', name: 'old', expiresAt: new Date(Date.now() - 1000) })
  expect((await call(expired.key)).status).toBe(401)
})
`,
    )
    expect((await typecheck(dir)).text.trim()).toBe('')
    const tests = await exec(['bun', 'test', 'test/keys.test.ts'], dir)
    expect(tests.code, tests.text).toBe(0)
  }, 120_000)
})

describe('an app with outgoing webhooks on sqlite runs', () => {
  it('add webhooks → db generate → db migrate → an emitted event reaches a customer', async () => {
    const dir = await scaffold('hooks-live', ['--database', 'sqlite', '--auth', 'none', '--yes'])
    const dbFile = join(dir, 'hooks.db')
    const before = process.env.DATABASE_URL
    process.env.DATABASE_URL = `file:${dbFile}`
    onTestFinished(() => {
      if (before === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = before
    })
    const step = async (...args: string[]) => {
      const r = await tmn([...args, '--json'], { cwd: dir })
      expect(JSON.parse(r.out), `tmn ${args.join(' ')}: ${r.out}${r.err}`).toMatchObject({
        ok: true,
      })
    }
    await step('add', 'webhooks', '--yes', '--no-install')
    await step('db', 'generate', '--name', 'init')
    await step('db', 'migrate')
    const file = join(dir, 'src/webhooks/webhooks.ts')
    await writeFile(
      file,
      `import { event, t } from 'temenos'
import { webhookEvent } from '@temenosjs/webhooks'
export const LoanCreated = event('loan.created', t.Object({ memberId: t.String() }))
${(await read(dir, 'src/webhooks/webhooks.ts')).replace('events: []', 'events: [webhookEvent(LoanCreated, { owner: (loan) => loan.memberId })]')}`,
    )
    await writeFile(
      join(dir, 'test/hooks.test.ts'),
      `import { expect, it } from 'bun:test'
import { deliverWebhooks, webhookEndpoints } from '@temenosjs/webhooks'
import { emit, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'

process.env.DATABASE_URL = 'file:${dbFile}'
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64')
const { app } = await import('../src/app')
const { LoanCreated } = await import('../src/webhooks/webhooks')

it('delivers', async () => {
  const got: unknown[] = []
  const customer = Bun.serve({ port: 0, fetch: async (r) => (got.push(await r.json()), new Response('ok')) })
  const t = testApp(app)
  await runWithContext(t, async () => {
    await webhookEndpoints.create({ owner: 'm-1', url: \`http://localhost:\${customer.port}/\` })
    emit(LoanCreated, { memberId: 'm-1' })
  })
  await t.events.flush()
  expect(await runWithContext(t, deliverWebhooks)).toBe(1)
  expect(got).toMatchObject([{ type: 'loan.created', data: { memberId: 'm-1' } }])
  await t.stop()
  customer.stop(true)
})
`,
    )
    expect((await typecheck(dir)).text.trim()).toBe('')
    const tests = await exec(['bun', 'test', 'test/hooks.test.ts'], dir)
    expect(tests.code, tests.text).toBe(0)
  }, 120_000)
})

describe('a Prisma app', () => {
  it('tmn add prisma writes the client, the schema and the config, and keeps one database provider', async () => {
    const dir = await scaffold('pr-app', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const added = await run(['add', 'prisma', '--yes', '--no-install', '--json'], dir)
    expect(added.code, added.out + added.err).toBe(0)
    expect(await read(dir, 'src/app.ts')).toContain("from '@temenosjs/prisma'")
    expect(await read(dir, 'src/app.ts')).toContain('prisma(db, { pool })')
    expect(await read(dir, 'src/database/db.ts')).toContain('postgres({ contract')
    expect(await read(dir, 'prisma/schema.prisma')).toStartWith('// use prisma-8')
    expect(await read(dir, 'prisma.config.ts')).toContain('DATABASE_URL')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(Object.keys(pkg.dependencies)).toEqual(
      expect.arrayContaining(['@temenosjs/prisma', '@prisma/orm-postgres', 'pg']),
    )
    expect(Object.keys(pkg.devDependencies)).toContain('prisma')
    // one provider per contract, and what only works with Drizzle says so
    const second = await run(['add', 'drizzle', '--yes', '--no-install', '--json'], dir)
    expect(second.code).not.toBe(0)
    expect(second.out + second.err).toContain('already provided by prisma')
    const resource = await run(['gen', 'resource', 'books', '--json'], dir)
    expect(resource.code).not.toBe(0)
    expect(resource.out + resource.err).toContain('uses Prisma')
    const seed = await run(['db', 'seed', '--json'], dir)
    expect(seed.out + seed.err).toContain('defineSeed')
    const removed = await run(['remove', 'prisma', '--yes', '--no-install', '--json'], dir)
    expect(removed.code, removed.out + removed.err).toBe(0)
    expect(await read(dir, 'src/app.ts')).not.toContain('prisma')
    expect(await read(dir, 'src/database/db.ts')).toContain('postgres({') // kept: it may have been edited
  })
})

const PG_SERVER =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const pgReachable = await new SQL(PG_SERVER).unsafe('select 1').then(
  () => true,
  () => false,
)

/** An empty database for a test, dropped after it, and named by DATABASE_URL while it runs. */
async function throwaway(database: string): Promise<string> {
  const url = PG_SERVER.replace(/\/[^/?]+(\?|$)/, `/${database}$1`)
  const onServer = async (...statements: string[]) => {
    const admin = new SQL(PG_SERVER)
    for (const statement of statements) await admin.unsafe(statement)
    await admin.close()
  }
  const drop = `drop database if exists ${database} with (force)`
  await onServer(drop, `create database ${database}`)
  const before = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  onTestFinished(async () => {
    if (before === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = before
    await onServer(drop)
  })
  return url
}

const PRISMA_MODULES = join(REPO, 'plugins/prisma/node_modules')

/** Runs `tmn <args> --json` in `dir` and gives its data; it must succeed. */
const stepIn =
  (dir: string) =>
  async (...args: string[]) => {
    const r = await tmn([...args, '--json'], { cwd: dir })
    const body = JSON.parse(r.out) as Json
    expect(body, `tmn ${args.join(' ')}: ${r.out}${r.err}`).toMatchObject({ ok: true })
    return body.data as Json
  }

const addModel = async (dir: string, model: string) =>
  writeFile(
    join(dir, 'prisma/schema.prisma'),
    `${await read(dir, 'prisma/schema.prisma')}\n${model}\n`,
  )

const BOOK = `model Book {
  id    Int    @id @default(autoincrement())
  title String
  isbn  String @unique

  @@map("books")
}`

/** The app is not installed (it is not published yet): it borrows what the Prisma plugin has. */
const borrowPrisma = (dir: string) => symlink(PRISMA_MODULES, join(dir, 'node_modules'))

/** The packages of the Prisma plugin for an app on Prisma 7: there `prisma` is 8 and `prisma7` is 7. */
async function borrowPrisma7(dir: string) {
  await mkdir(join(dir, 'node_modules'))
  for (const name of await readdir(PRISMA_MODULES))
    if (!name.startsWith('.') && name !== 'prisma')
      await symlink(
        join(PRISMA_MODULES, name),
        join(dir, 'node_modules', name === 'prisma7' ? 'prisma' : name),
      )
}

/** Turns an app of today into one that `tmn add prisma` made when it wrote Prisma 7. */
async function onPrisma7(dir: string) {
  await rm(join(dir, 'src/database'), { recursive: true })
  const files = {
    'prisma.config.ts': `import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: './prisma/schema.prisma',
  migrations: { path: './prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
})
`,
    'prisma/schema.prisma': `generator client {
  provider = "prisma-client"
  output   = "../src/database/generated"
}

datasource db {
  provider = "postgresql"
}
`,
    'src/database/db.ts': `import { PrismaPg } from '@prisma/adapter-pg'
import { database } from 'temenos'
import { env } from '../config/env'
import { PrismaClient } from './generated/client'

const adapter = new PrismaPg({ connectionString: env.DATABASE_URL, max: 10 })
export const db = database(new PrismaClient({ adapter }))
`,
    'src/app.ts': (await read(dir, 'src/app.ts'))
      .replace('prisma(db, { pool })', 'prisma(db)')
      .replace('{ db, pool }', '{ db }'),
  }
  await mkdir(join(dir, 'src/database'))
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text)
}

const prisma7 = async (dir: string, ...args: string[]) => {
  const bin = join(dir, 'node_modules/prisma/build/index.js')
  const done = await exec(['bun', '--bun', bin, ...args], dir)
  expect(done.code, done.text).toBe(0)
}

describe.skipIf(!pgReachable)('a Prisma app grown through the CLI runs', () => {
  const plain = ['--database', 'none', '--auth', 'none', '--queue', 'none']

  it('add prisma → db generate → db migrate → typecheck → test', async () => {
    const dir = await scaffold('pr-live', plain)
    await throwaway('temenos_cli_prisma')
    await borrowPrisma(dir)
    const step = stepIn(dir)
    await step('add', 'prisma', '--yes', '--no-install')
    // the contract that comes with the app is the one of its schema
    const contract = await read(dir, 'src/database/contract.json')
    const types = await read(dir, 'src/database/contract.d.ts')
    await exec(
      ['bun', '--bun', join(PRISMA_MODULES, 'prisma/dist/prisma.js'), 'contract', 'emit'],
      dir,
    )
    expect(await read(dir, 'src/database/contract.json')).toBe(contract)
    expect(await read(dir, 'src/database/contract.d.ts')).toBe(types)
    expect((await typecheck(dir)).text.trim()).toBe('')

    await addModel(dir, BOOK)
    const made = await step('db', 'generate', '--name', 'books')
    expect(made.created).toEqual([
      expect.stringMatching(/^prisma\/migrations\/app\/.*_books\/migration\.ts$/),
    ])
    expect(await read(dir, made.created[0])).toContain("table: 'books'")
    expect((await step('db', 'generate')).created).toEqual([])
    // a second one before the first has run
    const schema = await read(dir, 'prisma/schema.prisma')
    await writeFile(
      join(dir, 'prisma/schema.prisma'),
      schema.replace('  title String\n  isbn', '  title String\n  shelf String?\n  isbn'),
    )
    expect((await step('db', 'generate', '--name', 'shelf')).created).toHaveLength(1)
    expect(await step('db', 'migrate')).toEqual({ total: 2, applied: 2 })
    expect(await step('db', 'migrate')).toEqual({ total: 2, applied: 0 })

    await writeFile(
      join(dir, 'test/books.test.ts'),
      `import { expect, it } from 'bun:test'
import { db } from '../src/database/db'

it('stores a book through the migrated table', async () => {
  await db.orm.public.Book.create({ title: 'Dune', isbn: '1', shelf: 'A3' })
  expect((await db.orm.public.Book.all()).map((b) => b.title)).toEqual(['Dune'])
})
`,
    )
    expect((await typecheck(dir)).text.trim()).toBe('')
    const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir)
    expect(tests.code, tests.text).toBe(0)

    // a field that goes away takes its data with it: nobody is here to say so
    await writeFile(join(dir, 'prisma/schema.prisma'), schema)
    const asked = await tmn(['db', 'generate', '--name', 'no-shelf', '--json'], { cwd: dir })
    const { error } = JSON.parse(asked.out) as Json
    expect(error.code).toBe('NEEDS_ANSWER')
    const command = /bunx prisma (migration plan .* --delete Book\.shelf)/.exec(error.message)?.[1]
    const planned = await exec(
      ['bun', '--bun', join(PRISMA_MODULES, 'prisma/dist/prisma.js'), ...`${command}`.split(' ')],
      dir,
    )
    expect(planned.code, planned.text).toBe(0)
    // back at the first contract: the next one still starts at the newest migration
    expect(await step('db', 'migrate')).toEqual({ total: 3, applied: 1 })
    expect((await step('db', 'generate')).created).toEqual([])

    // written by hand
    const [custom] = (await step('db', 'generate', '--custom', '--name', 'by-hand')).created
    const ran = await exec(['bun', custom], dir)
    expect(ran.code, ran.text).toBe(0)

    await writeFile(join(dir, 'prisma/schema.prisma'), `${schema}\nmodel Broken {`)
    const broken = await tmn(['db', 'generate', '--json'], { cwd: dir })
    expect(JSON.parse(broken.out).error.message).toContain('prisma contract emit failed')
  }, 120_000)

  it('an app on Prisma 7: db generate → db migrate → prisma generate → typecheck → test', async () => {
    const dir = await scaffold('pr-live-7', plain)
    await borrowPrisma7(dir)
    await throwaway('temenos_cli_prisma7')
    const step = stepIn(dir)
    await step('add', 'prisma', '--yes', '--no-install')
    await onPrisma7(dir)
    await addModel(dir, BOOK)
    const made = await step('db', 'generate', '--name', 'books')
    expect(made.created).toHaveLength(1)
    expect(await read(dir, made.created[0])).toContain('CREATE TABLE "books"')
    expect((await step('db', 'generate')).created).toEqual([])
    await step('db', 'migrate')
    await prisma7(dir, 'generate')
    await writeFile(
      join(dir, 'test/books.test.ts'),
      `import { expect, it } from 'bun:test'
import { db } from '../src/database/db'

it('stores a book through the migrated table', async () => {
  await db.book.create({ data: { title: 'Dune', isbn: '1' } })
  expect((await db.book.findMany()).map((b) => b.title)).toEqual(['Dune'])
})
`,
    )
    expect((await typecheck(dir)).text.trim()).toBe('')
    const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir)
    expect(tests.code, tests.text).toBe(0)
  }, 120_000)
})

const MONGO = process.env.TEST_MONGODB_URL ?? 'mongodb://localhost:27019/?directConnection=true'
const DYNAMO = process.env.TEST_DYNAMODB_URL ?? 'http://localhost:18000'
const dynamoReachable = await fetch(DYNAMO).then(
  () => true,
  () => false,
)
const mongoReachable = await Bun.connect({
  hostname: new URL(MONGO).hostname,
  port: Number(new URL(MONGO).port || 27017),
  socket: { data() {} },
}).then(
  (socket) => {
    socket.end()
    return true
  },
  () => false,
)

describe('tmn add better-auth on Prisma and MongoDB', () => {
  const grown = async (
    name: string,
    database: string,
    install: (dir: string) => Promise<void> = async () => {},
  ) => {
    const dir = await scaffold(name, ['--database', 'none', '--auth', 'none', '--queue', 'none'])
    await install(dir) // before the first command: Bun remembers a package that was not there
    const added = await run(['add', database, '--yes', '--no-install', '--json'], dir)
    expect(added.code, added.out + added.err).toBe(0)
    return dir
  }
  const addAuth = (dir: string) =>
    run(['add', 'better-auth', '--yes', '--no-install', '--json'], dir)

  it('prisma: writes auth.ts for Prisma and adds the models, once', async () => {
    const dir = await grown('pr-auth', 'prisma')
    const added = await addAuth(dir)
    expect(added.code, added.out + added.err).toBe(0)
    expect(data(added).notes.join(' ')).toContain('tmn db generate --name auth')
    expect(data(added).notes.join(' ')).not.toContain('prisma generate')
    const app = await read(dir, 'src/app.ts')
    expect(app.indexOf('betterAuth(auth)')).toBeGreaterThan(app.indexOf('prisma(db, { pool })'))
    expect(await read(dir, 'src/auth/auth.ts')).toContain("from '@temenosjs/better-auth/prisma'")
    expect(await read(dir, 'src/config/env.ts')).toContain('BETTER_AUTH_SECRET')
    expect(await Bun.file(join(dir, 'src/auth/schema.ts')).exists()).toBe(false)
    const schema = await read(dir, 'prisma/schema.prisma')
    expect([...schema.matchAll(/^model (\w+)/gm)].map((m) => m[1])).toEqual([
      'User',
      'Session',
      'Account',
      'Verification',
    ])
    // the database stays while Better Auth uses it
    const kept = await run(['remove', 'prisma', '--yes', '--no-install', '--json'], dir)
    expect(kept.out + kept.err).toContain('better-auth needs prisma')
    // auth.ts takes its adapter from the package
    const used = await run(['remove', 'better-auth', '--yes', '--no-install', '--json'], dir)
    expect(used.out + used.err).toContain('auth.ts still imports @temenosjs/better-auth')
    const removed = await run(
      ['remove', 'better-auth', '--force', '--yes', '--no-install', '--json'],
      dir,
    )
    expect(removed.code, removed.out + removed.err).toBe(0)
    expect(data(removed).notes.join(' ')).toContain('Kept its models in prisma/schema.prisma')
    expect(await read(dir, 'src/app.ts')).not.toContain('betterAuth')
    // added again: no model twice
    const again = await addAuth(dir)
    expect(data(again).notes.join(' ')).toContain(
      'already has User, Session, Account, Verification',
    )
    expect(await read(dir, 'prisma/schema.prisma')).toBe(schema)
  })

  it.each([
    ['better-auth-prisma', 'better-auth.prisma'],
    ['better-auth-prisma7', 'better-auth-prisma7.prisma'],
  ])('the models are the ones in the guide: %s', async (snippet, template) => {
    const guide = await Bun.file(join(REPO, 'docs/snippets', snippet, 'schema.prisma')).text()
    const models = await Bun.file(join(REPO, 'packages/temenos/templates/prisma', template)).text()
    const region = guide.split('// #region models\n')[1]?.split('// #endregion')[0] as string
    expect(models).toEndWith(region)
  })

  it("prisma: a User model of the app's own is left alone, and the answer says so", async () => {
    const dir = await grown('pr-own-user', 'prisma')
    const file = join(dir, 'prisma/schema.prisma')
    const own = `${await read(dir, 'prisma/schema.prisma')}\nmodel User {\n  id Int @id\n}\n`
    await writeFile(file, own)
    const added = await addAuth(dir)
    expect(added.code, added.out + added.err).toBe(0)
    expect(data(added).notes.join(' ')).toContain('already has User and was left as it is')
    expect(await read(dir, 'prisma/schema.prisma')).toBe(own)
  })

  it('kysely: says which databases it works on', async () => {
    const dir = await grown('ky-auth', 'kysely')
    const refused = await addAuth(dir)
    expect(refused.code).not.toBe(0)
    expect(refused.out + refused.err).toContain('needs a database (drizzle, prisma, mongodb)')
  })

  const signUp = (count: string) => `import { expect, it } from 'bun:test'
import { app } from '../src/app'
import { db } from '../src/database/db'

it('signs up', async () => {
  const res = await app.handle(
    new Request('http://localhost:3000/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify({ name: 'Ann', email: 'ann@example.com', password: 'password1234' }),
    }),
  )
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ user: { role: 'member' } })
  expect(await ${count}).toBe(1)
})
`

  it.skipIf(!pgReachable)(
    'a Prisma app signs people up',
    async () => {
      const dir = await grown('pr-auth-live', 'prisma', borrowPrisma)
      const url = await throwaway('temenos_cli_prisma_auth')
      const added = await addAuth(dir)
      expect(added.code, added.out + added.err).toBe(0)
      const step = stepIn(dir)
      await step('db', 'generate', '--name', 'auth')
      await step('db', 'migrate')
      const count = 'db.orm.public.User.aggregate((a) => ({ n: a.count() }))'
      const test = signUp(count).replace('.toBe(1)', '.toEqual({ n: 1 })')
      await writeFile(join(dir, 'test/auth.test.ts'), test)
      expect((await typecheck(dir)).text.trim()).toBe('')
      const env = { DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40) }
      const tests = await exec(['bun', 'test', 'test/auth.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )

  it.skipIf(!pgReachable)(
    'an app on Prisma 7 signs people up',
    async () => {
      const dir = await grown('pr-auth-live-7', 'prisma', borrowPrisma7)
      const url = await throwaway('temenos_cli_prisma7_auth')
      await onPrisma7(dir)
      const added = await addAuth(dir)
      expect(added.code, added.out + added.err).toBe(0)
      expect(data(added).notes.join(' ')).toContain('bunx prisma generate')
      expect(await read(dir, 'src/auth/auth.ts')).toContain("from 'better-auth/adapters/prisma'")
      const env = { DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40) }
      await prisma7(dir, 'generate')
      await prisma7(dir, 'db', 'push')
      await writeFile(join(dir, 'test/auth.test.ts'), signUp('db.user.count()'))
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/auth.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )

  it.skipIf(!mongoReachable)(
    'a MongoDB app signs people up',
    async () => {
      const dir = await grown('mongo-auth-live', 'mongodb')
      await symlink(join(REPO, 'plugins/mongodb/node_modules'), join(dir, 'node_modules'))
      const added = await addAuth(dir)
      expect(added.code, added.out + added.err).toBe(0)
      expect(await read(dir, 'src/auth/auth.ts')).toContain('mongodbAdapter(db)')
      const url = new URL(MONGO)
      url.pathname = '/temenos_cli_mongo_auth'
      const env = { MONGODB_URL: url.toString(), BETTER_AUTH_SECRET: 'x'.repeat(40) }
      await writeFile(
        join(dir, 'test/auth.test.ts'),
        signUp("db.collection('user').countDocuments()").replace(
          "it('signs up'",
          "await db.dropDatabase()\n\nit('signs up'",
        ),
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/auth.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )
})

describe('a Kysely app', () => {
  it('tmn add kysely writes the client and types; what only Drizzle or Prisma do says so; one provider', async () => {
    const dir = await scaffold('ky-app', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const added = await run(['add', 'kysely', '--yes', '--no-install', '--json'], dir)
    expect(added.code, added.out + added.err).toBe(0)
    expect(await read(dir, 'src/app.ts')).toContain("from '@temenosjs/kysely'")
    expect(await read(dir, 'src/database/db.ts')).toContain('PostgresDialect')
    expect(await read(dir, 'src/database/types.ts')).toContain('export interface DB')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(Object.keys(pkg.dependencies)).toEqual(
      expect.arrayContaining(['@temenosjs/kysely', 'kysely', 'pg']),
    )
    const second = await run(['add', 'prisma', '--yes', '--no-install', '--json'], dir)
    expect(second.out + second.err).toContain('already provided by kysely')
    const resource = await run(['gen', 'resource', 'books', '--json'], dir)
    expect(resource.out + resource.err).toContain('uses Kysely')
    for (const sub of ['generate', 'migrate', 'seed']) {
      const r = await run(['db', sub, '--json'], dir)
      expect(r.code).not.toBe(0)
      expect(r.out + r.err).toContain('no migration tool')
    }
    expect((await run(['remove', 'kysely', '--yes', '--no-install', '--json'], dir)).code).toBe(0)
    expect(await read(dir, 'src/app.ts')).not.toContain('kysely')
  })

  it('tmn add mongodb writes the client; Drizzle-only commands say so; one provider', async () => {
    const dir = await scaffold('mongo-app', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const added = await run(['add', 'mongodb', '--yes', '--no-install', '--json'], dir)
    expect(added.code, added.out + added.err).toBe(0)
    expect(await read(dir, 'src/app.ts')).toContain("from '@temenosjs/mongodb'")
    expect(await read(dir, 'src/database/db.ts')).toContain("from '@temenosjs/mongodb'")
    expect(await read(dir, 'src/config/env.ts')).toContain('MONGODB_URL')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(Object.keys(pkg.dependencies)).toEqual(
      expect.arrayContaining(['@temenosjs/mongodb', 'mongodb']),
    )
    const second = await run(['add', 'kysely', '--yes', '--no-install', '--json'], dir)
    expect(second.out + second.err).toContain('already provided by mongodb')
    const resource = await run(['gen', 'resource', 'books', '--json'], dir)
    expect(resource.out + resource.err).toContain('uses MongoDB')
    for (const sub of ['generate', 'migrate', 'seed']) {
      const r = await run(['db', sub, '--json'], dir)
      expect(r.code).not.toBe(0)
      expect(r.out + r.err).toContain('no migration tool')
    }
    const doctor = await run(['doctor', '--static', '--json'], dir)
    expect(doctor.out).toContain('replica set')
  })

  it.skipIf(!pgReachable)(
    'add kysely → typecheck → a test through the typed client runs',
    async () => {
      const dir = await scaffold('ky-live', [
        '--database',
        'none',
        '--auth',
        'none',
        '--queue',
        'none',
      ])
      const database = 'temenos_cli_kysely'
      const url = PG_SERVER.replace(/\/[^/?]+(\?|$)/, `/${database}$1`)
      const admin = new SQL(PG_SERVER)
      await admin.unsafe(`drop database if exists ${database} with (force)`)
      await admin.unsafe(`create database ${database}`)
      await admin.close()
      onTestFinished(async () => {
        const cleanup = new SQL(PG_SERVER)
        await cleanup.unsafe(`drop database if exists ${database} with (force)`)
        await cleanup.close()
      })
      // the app is not installed (it is not published yet): borrow the packages the Kysely plugin already has
      await symlink(join(REPO, 'plugins/kysely/node_modules'), join(dir, 'node_modules'))
      const added = await run(['add', 'kysely', '--yes', '--no-install', '--json'], dir)
      expect(added.code, added.out + added.err).toBe(0)
      await writeFile(
        join(dir, 'src/database/types.ts'),
        `import type { Generated } from 'kysely'

export interface DB {
  books: { id: Generated<number>; title: string }
}
`,
      )
      await writeFile(
        join(dir, 'test/books.test.ts'),
        `import { expect, it } from 'bun:test'
import { sql } from 'kysely'
import { db } from '../src/database/db'

it('stores a book through the typed client', async () => {
  await sql\`create table books (id serial primary key, title text not null)\`.execute(db)
  await db.insertInto('books').values({ title: 'Dune' }).execute()
  expect((await db.selectFrom('books').select('title').execute()).map((b) => b.title)).toEqual(['Dune'])
})
`,
      )
      const checked = await typecheck(dir)
      expect(checked.text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir, { DATABASE_URL: url })
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )
})

describe('ORM apps', () => {
  const grown = async (name: string, plugin: string) => {
    const dir = await scaffold(name, ['--database', 'none', '--auth', 'none', '--queue', 'none'])
    // the app is not installed: borrow the packages the plugin already has
    await symlink(join(REPO, `plugins/${plugin}/node_modules`), join(dir, 'node_modules'))
    const added = await run(['add', plugin, '--yes', '--no-install', '--json'], dir)
    expect(added.code, added.out + added.err).toBe(0)
    return dir
  }
  /** An empty database of the test's own, dropped at its end. */
  const ownDatabase = async (database: string) => {
    const onServer = async (...statements: string[]) => {
      const admin = new SQL(PG_SERVER)
      for (const statement of statements) await admin.unsafe(statement)
      await admin.close()
    }
    const drop = `drop database if exists ${database} with (force)`
    await onServer(drop, `create database ${database}`)
    onTestFinished(() => onServer(drop))
    return PG_SERVER.replace(/\/[^/?]+(\?|$)/, `/${database}$1`)
  }

  it.each([
    ['typeorm', 'TypeORM', 'typeorm migration:run', 'migrations are not checked'],
    ['mongoose', 'Mongoose', 'no migration tool', 'there are no migrations'],
    ['mikro-orm', 'MikroORM', 'mikro-orm migration:up', 'migrations are not checked'],
    ['sequelize', 'Sequelize', 'src/database/migrate.ts up', 'migrations are not checked'],
    ['dynamodb', 'DynamoDB', 'src/database/tables.ts', 'at most 100 writes'],
  ])(
    '%s: what only Drizzle or Prisma do says so; one provider',
    async (name, label, db, doctor) => {
      const dir = await grown(`orm-${name.slice(0, 2)}`, name)
      const second = await run(['add', 'kysely', '--yes', '--no-install', '--json'], dir)
      expect(second.out + second.err).toContain(`already provided by ${name}`)
      const resource = await run(['gen', 'resource', 'books', '--json'], dir)
      expect(resource.out + resource.err).toContain(`uses ${label}`)
      for (const sub of ['generate', 'migrate', 'seed', 'studio']) {
        const r = await run(['db', sub, '--json'], dir)
        expect(r.code).not.toBe(0)
        expect(r.out + r.err).toContain(db)
      }
      expect((await run(['gen', 'module', 'books', '--json'], dir)).code).toBe(0)
      expect((await run(['doctor', '--static', '--json'], dir)).out).toContain(doctor)
      expect((await typecheck(dir)).text.trim()).toBe('')
      const removed = await run(['remove', name, '--yes', '--force', '--no-install', '--json'], dir)
      expect(removed.code, removed.out + removed.err).toBe(0)
      expect(await read(dir, 'src/app.ts')).not.toContain(name)
    },
  )

  it.skipIf(!pgReachable)(
    'typeorm: an entity of each kind → its own commands make and run a migration → the app uses them',
    async () => {
      const dir = await grown('typeorm-live', 'typeorm')
      const env = { DATABASE_URL: await ownDatabase('temenos_cli_typeorm') }
      const tsconfig = JSON.parse(await read(dir, 'tsconfig.json'))
      Object.assign(tsconfig.compilerOptions, {
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      })
      await writeFile(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig))
      await writeFile(
        join(dir, 'src/database/entities.ts'),
        `import { Column, Entity, EntitySchema, PrimaryGeneratedColumn } from 'typeorm'

export interface Book {
  id: number
  title: string
}
export const BookEntity = new EntitySchema<Book>({
  name: 'Book',
  tableName: 'books',
  columns: { id: { type: Number, primary: true, generated: true }, title: { type: String } },
})

@Entity('members')
export class Member {
  @PrimaryGeneratedColumn()
  id!: number
  // no type given: it comes from emitDecoratorMetadata
  @Column()
  name!: string
}

export const entities = [BookEntity, Member]
`,
      )
      const typeorm = async (...args: string[]) => {
        const bin = join(dir, 'node_modules/typeorm/cli.js')
        const done = await exec(
          ['bun', '--bun', bin, ...args, '-d', 'src/database/db.ts'],
          dir,
          env,
        )
        expect(done.code, done.text).toBe(0)
      }
      await typeorm('migration:generate', 'src/database/migrations/Books')
      // the project's tsconfig wants types imported as types, as the plugin's page says
      const migrations = join(dir, 'src/database/migrations')
      for (const file of await readdir(migrations)) {
        const source = await read(migrations, file)
        await writeFile(join(migrations, file), source.replace(/^import \{/, 'import type {'))
      }
      await typeorm('migration:run')
      await writeFile(
        join(dir, 'test/books.test.ts'),
        `import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from '../src/app'
import { db } from '../src/database/db'
import { BookEntity, Member } from '../src/database/entities'

it('stores through both, and undoes both', async () => {
  const t = testApp(app, { database: 'rollback' })
  await t.ready()
  await db.getRepository(BookEntity).save({ title: 'Dune' })
  await db.getRepository(Member).save({ name: 'Ann' })
  expect(await db.getRepository(Member).find()).toEqual([{ id: 1, name: 'Ann' }])
  await t.stop()
  expect(await db.getRepository(BookEntity).count()).toBe(0)
  expect(await db.showMigrations()).toBe(false)
})
`,
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )

  it.skipIf(!mongoReachable)(
    'mongoose: a model → typecheck → the app uses it; routes are listed with the database down',
    async () => {
      const dir = await grown('mongoose-live', 'mongoose')
      const url = new URL(MONGO)
      url.pathname = '/temenos_cli_mongoose'
      await writeFile(
        join(dir, 'test/books.test.ts'),
        `import { expect, it } from 'bun:test'
import { Schema } from 'mongoose'
import { runWithContext, transaction } from 'temenos'
import { app } from '../src/app'
import { db } from '../src/database/db'

const Book = db.model('Book', new Schema({ title: { type: String, required: true } }))

it('stores a book, and undoes one', async () => {
  await runWithContext(app, async () => {
    await transaction(() => Book.create({ title: 'Dune' }))
    await transaction(async () => {
      await Book.create({ title: 'Emma' })
      throw new Error('undo')
    }).catch(() => {})
    expect((await Book.find()).map((book) => book.title)).toEqual(['Dune'])
  })
  await db.dropDatabase()
  await db.close()
})
`,
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir, {
        MONGODB_URL: url.toString(),
      })
      expect(tests.code, tests.text).toBe(0)
      const routes = await exec(
        ['bun', join(REPO, 'packages/temenos/src/cli/bin.ts'), 'routes'],
        dir,
        {
          MONGODB_URL: 'mongodb://127.0.0.1:1/none',
        },
      )
      expect(routes.code, routes.text).toBe(0)
    },
    120_000,
  )

  it.skipIf(!pgReachable)(
    'mikro-orm: an entity → its own commands make and run a migration → the app uses it',
    async () => {
      const dir = await grown('mikro-live', 'mikro-orm')
      const env = { DATABASE_URL: await ownDatabase('temenos_cli_mikro') }
      await writeFile(
        join(dir, 'src/database/entities.ts'),
        `import { defineEntity, p } from '@mikro-orm/postgresql'

export const Book = defineEntity({
  name: 'Book',
  tableName: 'books',
  properties: { id: p.integer().primary(), title: p.string() },
})
export const entities = [Book]
`,
      )
      const bin = join(dir, 'node_modules/@mikro-orm/cli/cli.js')
      for (const command of ['migration:create', 'migration:up', 'migration:check']) {
        const done = await exec(['bun', '--bun', bin, command], dir, env)
        expect(done.code, done.text).toBe(0)
      }
      await writeFile(
        join(dir, 'test/books.test.ts'),
        `import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from '../src/app'
import { orm } from '../src/database/db'
import { Book } from '../src/database/entities'

it('stores a book, and undoes it', async () => {
  const t = testApp(app, { database: 'rollback' })
  await t.ready()
  const book = orm.em.create(Book, { title: 'Dune' })
  await orm.em.flush()
  expect(book.id).toBe(1)
  expect(await orm.em.count(Book)).toBe(1)
  await t.stop()
  expect(await orm.em.fork().count(Book)).toBe(0)
})
`,
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )

  it.skipIf(!pgReachable)(
    'sequelize: a migration made and run by the script → a model → the app uses it',
    async () => {
      const dir = await grown('sequelize-live', 'sequelize')
      const env = { DATABASE_URL: await ownDatabase('temenos_cli_sequelize') }
      const migrate = async (...args: string[]) => {
        const done = await exec(['bun', 'src/database/migrate.ts', ...args], dir, env)
        expect(done.code, done.text).toBe(0)
        return done.text
      }
      await migrate('create', '--name', 'books.ts')
      expect(await migrate('up')).toContain('applied 1 migrations')
      expect(await migrate('up')).toContain('applied 0 migrations')
      await writeFile(
        join(dir, 'test/books.test.ts'),
        `import { expect, it } from 'bun:test'
import { DataTypes } from 'sequelize'
import { testApp } from 'temenos/testing'
import { app } from '../src/app'
import { db } from '../src/database/db'

const id = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }
const Book = db.define('book', { id }, { tableName: 'books' })

it('stores a book, and undoes it', async () => {
  const t = testApp(app, { database: 'rollback' })
  await t.ready()
  await Book.create()
  expect(await Book.count()).toBe(1)
  await t.stop()
  expect(await Book.count()).toBe(0)
})
`,
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/books.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
      expect(await migrate('down')).toContain('reverted 1 migrations')
    },
    120_000,
  )

  it.skipIf(!dynamoReachable)(
    'dynamodb: the script makes the tables → the app writes to them',
    async () => {
      const dir = await grown('dynamodb-live', 'dynamodb')
      // the server is shared with the plugin's own tests, so the app gets a table of its own
      for (const file of ['src/database/tables.ts', 'src/app.ts']) {
        const source = await read(dir, file)
        expect(source).toContain("'temenos'")
        await writeFile(
          join(dir, file),
          source
            .replaceAll("'temenos')", "'cli_temenos')")
            .replaceAll("table: 'temenos'", "table: 'cli_temenos'"),
        )
      }
      const env = { DYNAMODB_ENDPOINT: DYNAMO }
      for (let i = 0; i < 2; i++) {
        const made = await exec(['bun', 'src/database/tables.ts'], dir, env)
        expect(made.code, made.text).toBe(0)
      }
      await writeFile(
        join(dir, 'test/audit.test.ts'),
        `import { expect, it } from 'bun:test'
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb'
import { audit, runWithContext, transaction } from 'temenos'
import { app } from '../src/app'
import { db } from '../src/database/db'

it('writes at the end of a transaction', async () => {
  await runWithContext(app, async () => {
    await transaction(() => audit.record('book.added'))
    await transaction(async () => {
      await audit.record('book.lost')
      throw new Error('undo')
    }).catch(() => {})
    expect((await audit.list({})).data.map((e) => e.action)).toEqual(['book.added'])
  })
  await db.send(new DeleteTableCommand({ TableName: 'cli_temenos' }))
})
`,
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const tests = await exec(['bun', 'test', 'test/audit.test.ts'], dir, env)
      expect(tests.code, tests.text).toBe(0)
    },
    120_000,
  )
})
