import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDialect } from '../src/cli/dialect'
import { scanMigrations } from '../src/cli/inspect/migrations'
import { exec, GENERATED, read, scaffold, tmn, typecheck } from './helpers/scaffold'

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
    ['mysql', '@temenos/drizzle/mysql', "dialect: 'mysql'", 'drizzle-orm/mysql2'],
    ['sqlite', '@temenos/drizzle/sqlite', "dialect: 'sqlite'", 'drizzle-orm/bun-sqlite'],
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
      expect(Object.keys(pkg.dependencies)).toContain('@temenos/drizzle')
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
    expect(await read(dir, 'src/app.ts')).toContain("from '@temenos/drizzle/sqlite'")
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
    ['mysql', 'mysqlTable', '@temenos/drizzle/mysql'],
    ['sqlite', 'sqliteTable', '@temenos/drizzle/sqlite'],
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
    pkg.dependencies['@temenos/pg-boss'] = '^0'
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
