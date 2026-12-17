// MICROSERVICES §13 / M7: tmn gen infra --target compose and tmn build --all on a generated system.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, linkToRepo, read, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON and YAML
type Json = any
const BARE = ['--database', 'none', '--auth', 'none', '--queue', 'none', '--yes']
const json = async (cwd: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd })).out) as Json

let system: string

beforeAll(async () => {
  await mkdir(GENERATED, { recursive: true })
  await rm(join(GENERATED, 'infra-system'), { recursive: true, force: true })
  expect((await json(GENERATED, 'new', 'system', 'infra-system', '--no-git')).ok).toBe(true)
  system = join(GENERATED, 'infra-system')
  const made = [
    await json(
      system,
      'gen',
      'service',
      'catalog',
      '--database',
      'postgres',
      '--auth',
      'none',
      '--queue',
      'none',
      '--yes',
    ),
    await json(
      system,
      'gen',
      'service',
      'loans',
      '--database',
      'sqlite',
      '--auth',
      'none',
      '--queue',
      'none',
      '--yes',
    ),
    await json(system, 'gen', 'service', 'gateway', ...BARE),
  ]
  for (const r of made) expect(r.ok).toBe(true)
  for (const name of ['catalog', 'loans', 'gateway'])
    await linkToRepo(join(system, 'services', name))
}, 120_000)
afterAll(async () => {
  await rm(join(GENERATED, 'infra-system'), { recursive: true, force: true })
})

describe('tmn gen infra --target compose', () => {
  it('writes a compose stack: every service, its migrations, one database each, the broker', async () => {
    const r = await json(system, 'gen', 'infra', '--target', 'compose')
    expect(r.ok).toBe(true)
    expect(r.data.created).toEqual([
      'infra/compose.yml',
      'infra/service.Dockerfile',
      'infra/service.Dockerfile.dockerignore',
      'infra/postgres/init.sql',
      'infra/.env.example',
    ])
    const byName = Object.fromEntries(r.data.services.map((s: Json) => [s.name, s]))
    expect(byName.catalog).toMatchObject({ database: 'postgres', migrates: true })
    expect(byName.loans).toMatchObject({ database: 'sqlite', migrates: true })
    expect(byName.gateway).toMatchObject({ database: 'none', migrates: false })

    const compose = Bun.YAML.parse(await read(system, 'infra/compose.yml')) as Json
    expect(Object.keys(compose.services).sort()).toEqual([
      'catalog',
      'catalog-migrate',
      'gateway',
      'loans',
      'loans-migrate',
      'postgres',
    ])
    const catalog = compose.services.catalog
    expect(catalog.build).toEqual({
      context: '..',
      dockerfile: 'infra/service.Dockerfile',
      args: { SERVICE_PATH: 'services/catalog' },
    })
    expect(catalog.environment).toMatchObject({
      NODE_ENV: 'production',
      PORT: '3000',
      SERVICE_NAME: 'catalog',
      LOANS_URL: 'http://loans:3000',
      GATEWAY_URL: 'http://gateway:3000',
    })
    // secrets are references, never values
    expect(catalog.environment.SERVICE_SECRET).toStartWith('${SERVICE_SECRET:?')
    expect(catalog.environment.DATABASE_URL).toContain('@postgres:5432/catalog')
    expect(catalog.environment.BROKER_DATABASE_URL).toContain('@postgres:5432/broker')
    expect(catalog.depends_on['catalog-migrate']).toEqual({
      condition: 'service_completed_successfully',
    })
    expect(catalog.depends_on.postgres).toEqual({ condition: 'service_healthy' })
    expect(catalog.healthcheck.test.join(' ')).toContain('/ready')
    expect(compose.services['catalog-migrate'].command).toEqual([
      'bun',
      'run',
      'tmn',
      'db',
      'migrate',
    ])
    // only the gateway is published when there is one
    expect(catalog.ports).toBeUndefined()
    expect(compose.services.gateway.ports).toEqual(['3000:3000'])
    // SQLite keeps its file on a volume the migration job shares
    expect(compose.services.loans.volumes).toEqual(['loans-data:/app/services/loans/data'])
    expect(compose.services['loans-migrate'].volumes).toEqual(compose.services.loans.volumes)
    expect(compose.services.loans.environment.DATABASE_URL).toBe(
      'file:/app/services/loans/data/loans.db',
    )
    expect(await read(system, 'infra/postgres/init.sql')).toContain('CREATE DATABASE catalog;')
    expect(await read(system, 'infra/postgres/init.sql')).toContain('CREATE DATABASE broker;')
    const env = await read(system, 'infra/.env.example')
    expect(env).toContain('SERVICE_SECRET=')
    expect(env).toContain('POSTGRES_PASSWORD=')
  }, 60_000)

  it('writes its own files again, and never replaces one you wrote', async () => {
    await writeFile(join(system, 'infra/service.Dockerfile'), 'FROM scratch\n')
    const again = await json(system, 'gen', 'infra')
    expect(again.data.created).toEqual([])
    expect(again.data.skipped).toEqual(['infra/service.Dockerfile'])
    expect(await read(system, 'infra/service.Dockerfile')).toBe('FROM scratch\n')
    const forced = await json(system, 'gen', 'infra', '--force')
    expect(forced.data.changed).toEqual(['infra/service.Dockerfile'])
  }, 60_000)

  it('says k8s comes later, and needs a workspace', async () => {
    expect((await json(system, 'gen', 'infra', '--target', 'k8s')).error.code).toBe('NOT_YET')
    expect((await json(system, 'gen', 'infra', '--target', 'nomad')).error.code).toBe('USAGE')
    const outside = join(GENERATED, 'no-system-infra')
    await mkdir(outside, { recursive: true })
    expect((await json(outside, 'gen', 'infra')).error.code).toBe('NO_WORKSPACE')
  })
})

describe('tmn build --all', () => {
  it('bundles every service into its own dist/', async () => {
    const r = await json(system, 'build', '--all')
    expect(r.ok).toBe(true)
    expect(r.data.services.map((s: Json) => [s.service, s.ok])).toEqual([
      ['catalog', true],
      ['loans', true],
      ['gateway', true],
    ])
    for (const name of ['catalog', 'loans', 'gateway'])
      expect(existsSync(join(system, 'services', name, 'dist/main.js'))).toBe(true)
  }, 120_000)

  it('builds the services named, and refuses one that is not there', async () => {
    const r = await json(system, 'build', 'loans')
    expect(r.data.services.map((s: Json) => s.service)).toEqual(['loans'])
    expect((await json(system, 'build', 'nope')).error.code).toBe('USAGE')
    expect((await json(system, 'build', 'loans', '--outfile', 'x')).error.code).toBe('USAGE')
  }, 60_000)
})
