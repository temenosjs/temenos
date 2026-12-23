// Day-one setup of a system (ADR-122): tmn new system writes a development compose file and a
// ready .env, tmn gen service wires the broker, the outbox/inbox/saga tables and the contracts
// package, tmn commands in a service get the system's settings, and tmn dev --all creates the
// local databases.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { freePort } from '../src/cli/commands/system'
import { ensurePostgresDatabase, localPostgres, prepareDatabases } from '../src/cli/dev-databases'
import { parseWorkspace, systemDefaults } from '../src/cli/workspace'
import { databaseReachable, TEST_DATABASE_URL } from './db-support'
import { GENERATED, read, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const json = async (cwd: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd })).out) as Json

const system = join(GENERATED, 'setup-system')
const natsSystem = join(GENERATED, 'setup-nats')
const portSystem = join(GENERATED, 'setup-port')

beforeAll(async () => {
  await mkdir(GENERATED, { recursive: true })
  for (const dir of [system, natsSystem]) await rm(dir, { recursive: true, force: true })
  expect(
    (await json(GENERATED, 'new', 'system', 'setup-system', '--db-port', '5432', '--no-git')).ok,
  ).toBe(true)
  expect(
    (await json(GENERATED, 'new', 'system', 'setup-nats', '--broker', 'nats', '--no-git')).ok,
  ).toBe(true)
})
afterAll(async () => {
  for (const dir of [system, natsSystem, portSystem])
    await rm(dir, { recursive: true, force: true })
})

describe('tmn new system', () => {
  it('writes a development compose file and a ready .env with a secret and the broker', async () => {
    const compose = await read(system, 'compose.yml')
    expect(compose).toContain('image: postgres:17')
    expect(compose).toContain('max_connections=300')
    expect(compose).not.toContain('nats')
    const env = await read(system, '.env')
    expect(env).toMatch(/^SERVICE_SECRET=\S{32,}$/m)
    expect(env).toContain('BROKER_DATABASE_URL=postgres://postgres:postgres@localhost:5432/broker')
    expect(await read(system, '.env.example')).toMatch(/^SERVICE_SECRET=$/m)
    expect(await read(system, '.gitignore')).toContain('.env\n')
  })

  it('puts tmn on the machine (bun install) before the first tmn command', async () => {
    await rm(join(GENERATED, 'setup-order'), { recursive: true, force: true })
    const r = await json(GENERATED, 'new', 'system', 'setup-order', '--no-git')
    await rm(join(GENERATED, 'setup-order'), { recursive: true, force: true })
    const steps = r.data.nextSteps as string[]
    expect(steps.indexOf('bun install')).toBeLessThan(
      steps.indexOf('bunx temenos gen service catalog'),
    )
    expect(steps.at(-1)).toBe('bunx temenos dev --all')
  })

  it('--db-port: compose publishes Postgres there, and new services take it from the .env', async () => {
    await rm(portSystem, { recursive: true, force: true })
    const r = await json(GENERATED, 'new', 'system', 'setup-port', '--db-port', '5433', '--no-git')
    expect(r.data.dbPort).toBe(5433)
    // compose reads POSTGRES_PORT from the .env next to it
    expect(await read(portSystem, 'compose.yml')).toContain(
      `"127.0.0.1:$\{POSTGRES_PORT:-5432}:5432"`,
    )
    const env = await read(portSystem, '.env')
    expect(env).toMatch(/^POSTGRES_PORT=5433$/m)
    expect(env).toContain('localhost:5433/broker')
    expect((await json(portSystem, 'gen', 'service', 'fines', '--auth', 'none', '--yes')).ok).toBe(
      true,
    )
    const dir = join(portSystem, 'services/fines')
    for (const file of ['.env', '.env.test', '.env.example'])
      expect(await read(dir, file)).not.toContain('localhost:5432')
    expect(await read(dir, '.env')).toContain('localhost:5433/fines')
    expect(await read(dir, '.env.test')).toContain('localhost:5433/fines_test')
    expect((await json(GENERATED, 'new', 'system', 'setup-y', '--db-port', 'big')).error.code).toBe(
      'USAGE',
    )
  }, 60_000)

  it('picks the next free port when 5432 is taken', async () => {
    const taken = Bun.listen({ hostname: '0.0.0.0', port: 0, socket: { data() {} } })
    try {
      expect(await freePort(taken.port)).toBeGreaterThan(taken.port)
    } finally {
      taken.stop(true)
    }
    expect(await freePort(taken.port)).toBe(taken.port)
  })

  it('--broker nats: the workspace, the compose file and the .env name NATS', async () => {
    const file = join(natsSystem, 'temenos.workspace.ts')
    expect(parseWorkspace(file, await read(natsSystem, 'temenos.workspace.ts')).broker).toBe('nats')
    expect(await read(natsSystem, 'compose.yml')).toContain('image: nats:2.12')
    expect(await read(natsSystem, '.env')).toContain('NATS_URL=nats://localhost:4222')
    expect(
      (await json(GENERATED, 'new', 'system', 'setup-x', '--broker', 'kafka')).error.code,
    ).toBe('USAGE')
  })
})

describe('tmn gen service', () => {
  it('wires the broker, the messaging tables, the contracts package, .env and .env.test', async () => {
    const r = await json(system, 'gen', 'service', 'loans', '--auth', 'none', '--yes')
    expect(r.ok).toBe(true)
    // the same command tmn new system gives: tmn comes with the system's packages
    expect((r.data.nextSteps as string[]).at(-1)).toBe('bunx temenos dev --all')
    const dir = join(system, 'services/loans')
    const app = await read(dir, 'src/app.ts')
    expect(app).toContain('brokerPostgres({ url: env.BROKER_DATABASE_URL })')
    expect(app).toContain(
      'drizzle(db, { outbox: outboxEvents, inbox: inboxMessages, sagas: sagaRuns })',
    )
    const schema = await read(dir, 'src/database/schema.ts')
    expect(schema).toContain('export const outboxEvents = outboxTable()')
    expect(schema).toContain('export const sagaRuns = sagaTable()')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(pkg.dependencies['@setup-system/contracts']).toBe('workspace:*')
    expect(pkg.dependencies['@temenosjs/broker-postgres']).toBeDefined()
    // the root .env gives the secret and the broker: the service's own .env leaves them out
    const env = await read(dir, '.env')
    expect(env).toContain('DATABASE_URL=postgres://postgres:postgres@localhost:5432/loans')
    expect(env).not.toContain('SERVICE_SECRET')
    expect(env).not.toContain('BROKER_DATABASE_URL')
    expect(await read(dir, '.env.test')).toContain('localhost:5432/loans_test')
    // the generated test runs on a broker in memory
    const test = await read(dir, 'test/app.test.ts')
    expect(test).toContain('overrides: [[Broker, memoryBroker()]]')
    expect(test).toContain("BROKER_DATABASE_URL ??= 'postgres://")
  }, 60_000)

  it('uses NATS in a NATS system, and --no-broker leaves the broker out', async () => {
    expect(
      (await json(natsSystem, 'gen', 'service', 'catalog', '--auth', 'none', '--yes')).ok,
    ).toBe(true)
    expect(await read(natsSystem, 'services/catalog/src/app.ts')).toContain('.use(nats())')
    expect(
      (
        await json(
          natsSystem,
          'gen',
          'service',
          'fines',
          '--database',
          'none',
          '--auth',
          'none',
          '--queue',
          'none',
          '--no-broker',
          '--yes',
        )
      ).ok,
    ).toBe(true)
    const app = await read(natsSystem, 'services/fines/src/app.ts')
    expect(app).not.toContain('nats(')
    expect(existsSync(join(natsSystem, 'services/fines/.env.test'))).toBe(false)
  }, 60_000)
})

describe('a service run on its own', () => {
  it("gets the system's .env values, the addresses and its name, below its own .env and the shell", async () => {
    const dir = join(system, 'services/loans')
    await writeFile(
      join(dir, '.env.local'),
      'BROKER_DATABASE_URL=postgres://postgres:postgres@localhost:5432/mine\nSERVICE_SECRET=\n',
    )
    try {
      const values = await systemDefaults(dir, 'development')
      // the empty one does not hide the system's (unless another suite set it in this process's shell)
      if (!process.env.SERVICE_SECRET) expect(values.SERVICE_SECRET).toMatch(/\S{32,}/)
      expect(values.BROKER_DATABASE_URL).toBeUndefined() // the service's own wins
      expect(values.LOANS_URL).toBe('http://localhost:3001')
      expect(values.SERVICE_NAME).toBe('loans')
    } finally {
      await rm(join(dir, '.env.local'), { force: true })
    }
    expect(await systemDefaults(system)).toEqual({}) // the root is no service
    expect(await systemDefaults(GENERATED)).toEqual({})
  })

  it('a service command at the root of the system says where to run it', async () => {
    const r = await json(system, 'sagas', 'list')
    expect(r.error.code).toBe('NO_PROJECT')
    expect(r.error.message).toContain('--cwd services/loans')
  })
})

describe('tmn dev --all setup', () => {
  it('knows which addresses are local Postgres databases', () => {
    expect(localPostgres('postgres://u:p@localhost:5432/loans')).toEqual({
      server: 'postgres://u:p@localhost:5432/postgres',
      name: 'loans',
    })
    expect(localPostgres('postgres://u:p@db.example.com/loans')).toBeUndefined()
    expect(localPostgres('mysql://root@localhost/loans')).toBeUndefined()
    expect(localPostgres('postgres://u:p@localhost/x;drop')).toBeUndefined()
    expect(localPostgres(undefined)).toBeUndefined()
  })

  it('creates missing databases once, and says what a person still has to do', async () => {
    if (!(await databaseReachable())) {
      console.warn('skipped: no Postgres on', TEST_DATABASE_URL)
      return
    }
    const base = new URL(TEST_DATABASE_URL)
    const at = (name: string) => {
      const url = new URL(base)
      url.pathname = `/${name}`
      return url.href
    }
    const names = ['setup_loans', 'setup_loans_test', 'setup_broker']
    const admin = new SQL(at('postgres'))
    try {
      for (const name of names) await admin.unsafe(`drop database if exists "${name}"`)
      const dir = join(system, 'services/loans')
      await writeFile(join(dir, '.env'), `DATABASE_URL=${at('setup_loans')}\n`)
      await writeFile(join(dir, '.env.test'), `DATABASE_URL=${at('setup_loans_test')}\n`)
      const first = await prepareDatabases(
        'loans',
        dir,
        {
          BROKER_DATABASE_URL: at('setup_broker'),
        },
        {},
      )
      // the shell of the test run (other suites set DATABASE_URL) is left out: {}
      expect({ created: first.created.sort(), notes: first.notes }).toMatchObject({
        created: [...names].sort(),
      })
      // not installed here (@temenosjs/drizzle cannot be found): it says what to run
      expect(first.notes.join(' ')).toContain("run 'tmn db generate'")
      expect(first.generated).toBeUndefined()
      const again = await prepareDatabases(
        'loans',
        dir,
        {
          BROKER_DATABASE_URL: at('setup_broker'),
        },
        {},
      )
      expect(again.created).toEqual([])
      expect(await ensurePostgresDatabase(at('postgres'), 'setup_loans')).toBe(false)
    } finally {
      for (const name of names) await admin.unsafe(`drop database if exists "${name}"`)
      await admin.close()
    }
  }, 30_000)
})
