// MICROSERVICES §18 M1, the CLI half: tmn new system, tmn gen service, tmn dev --all,
// tmn doctor --system. The generated services run against this repository's sources.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseWorkspace } from '../src/cli/workspace'
import { freePort, GENERATED, linkToRepo, read, tmn, waitForServer } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const CLI = join(import.meta.dir, '../src/cli/bin.ts')
const BARE = ['--database', 'none', '--auth', 'none', '--queue', 'none', '--no-broker', '--yes']
const json = async (cwd: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd })).out) as Json

let system: string
let ports: { catalog: number; loans: number }

beforeAll(async () => {
  await mkdir(GENERATED, { recursive: true })
  await rm(join(GENERATED, 'lib-system'), { recursive: true, force: true })
  const made = await json(GENERATED, 'new', 'system', 'lib-system', '--no-git')
  expect(made.ok).toBe(true)
  system = join(GENERATED, 'lib-system')
  ports = { catalog: freePort(), loans: freePort() }
})
afterAll(async () => {
  await rm(join(GENERATED, 'lib-system'), { recursive: true, force: true })
})

describe('tmn new system', () => {
  it('writes a workspace with no service yet, the contracts package and the system rules', async () => {
    for (const file of [
      'package.json',
      'temenos.workspace.ts',
      'packages/contracts/package.json',
      'packages/contracts/src/index.ts',
      '.env.example',
      'AGENTS.md',
    ])
      expect(existsSync(join(system, file))).toBe(true)
    const pkg = JSON.parse(await read(system, 'package.json'))
    expect(pkg.workspaces).toEqual(['services/*', 'packages/*'])
    expect(pkg.scripts.dev).toBe('tmn dev --all')
    const file = join(system, 'temenos.workspace.ts')
    expect(parseWorkspace(file, await read(system, 'temenos.workspace.ts'))).toMatchObject({
      name: 'lib-system',
      services: {},
    })
  })

  it('refuses a bad name and a folder that is not empty', async () => {
    expect((await json(GENERATED, 'new', 'system', 'Lib System')).error.code).toBe('USAGE')
    expect((await json(GENERATED, 'new', 'system', 'lib-system')).error.code).toBe(
      'DIRECTORY_NOT_EMPTY',
    )
  })
})

describe('tmn gen service', () => {
  it('creates a service app, names it, and lists it in the workspace with its port', async () => {
    const r = await json(
      system,
      'gen',
      'service',
      'catalog',
      '--port',
      String(ports.catalog),
      ...BARE,
    )
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({
      name: 'catalog',
      package: '@lib-system/catalog',
      port: ports.catalog,
    })
    const dir = join(system, 'services/catalog')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(pkg.name).toBe('@lib-system/catalog')
    expect(pkg.exports).toEqual({ '.': './src/app.ts' })
    expect(pkg.dependencies['@elysiajs/eden']).toBeDefined()
    expect(await read(dir, 'src/app.ts')).toContain("service: { name: 'catalog' },")
    expect(await read(dir, 'src/config/env.ts')).toContain(`default: ${ports.catalog}`)
    expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false) // the system's AGENTS.md covers it

    // the next one takes the port given, and the workspace keeps both
    expect(
      (await json(system, 'gen', 'service', 'loans', '--port', String(ports.loans), ...BARE)).ok,
    ).toBe(true)
    const workspace = parseWorkspace(
      join(system, 'temenos.workspace.ts'),
      await read(system, 'temenos.workspace.ts'),
    )
    expect(workspace.services).toEqual({
      catalog: { path: 'services/catalog', port: ports.catalog },
      loans: { path: 'services/loans', port: ports.loans },
    })
  }, 60_000)

  it('picks the next free port, and refuses a name twice or a taken port', async () => {
    const other = join(GENERATED, 'lib-ports')
    await rm(other, { recursive: true, force: true })
    await json(GENERATED, 'new', 'system', 'lib-ports', '--no-git')
    expect((await json(other, 'gen', 'service', 'members', ...BARE)).data.port).toBe(3001)
    expect((await json(other, 'gen', 'service', 'fines', ...BARE)).data.port).toBe(3002)
    expect((await json(other, 'gen', 'service', 'fines', ...BARE)).error.code).toBe('EXISTS')
    expect(
      (await json(other, 'gen', 'service', 'books', '--port', '3001', ...BARE)).error.code,
    ).toBe('USAGE')
    await rm(other, { recursive: true, force: true })
  }, 60_000)

  it('needs a workspace', async () => {
    const outside = join(GENERATED, 'no-system')
    await mkdir(outside, { recursive: true })
    expect((await json(outside, 'gen', 'service', 'catalog', ...BARE)).error.code).toBe(
      'NO_WORKSPACE',
    )
  })
})

describe('the generated system', () => {
  beforeAll(async () => {
    for (const name of ['catalog', 'loans']) await linkToRepo(join(system, 'services', name))
    // a route on each side: loans asks catalog over HTTP through service()
    await mkdir(join(system, 'services/catalog/src/modules/books'), { recursive: true })
    await writeFile(
      join(system, 'services/catalog/src/modules/books/books.routes.ts'),
      `import { routes } from 'temenos'
export const bookRoutes = routes('/books', { public: true }).get('/:id', ({ params }) => ({ id: params.id, title: 'The Dispossessed' }))
export const reserveRoutes = routes('/internal/books', { internal: true }).post('/:id/reserve', ({ user }) => ({ for: user?.id ?? null }))
`,
    )
    const catalogApp = join(system, 'services/catalog/src/app.ts')
    await writeFile(
      catalogApp,
      (await read(system, 'services/catalog/src/app.ts'))
        .replace(
          "import { createApp } from 'temenos'",
          "import { createApp } from 'temenos'\nimport { bookRoutes, reserveRoutes } from './modules/books/books.routes'",
        )
        .replace(
          '})\n\n// The type',
          '})\n  .use(bookRoutes)\n  .use(reserveRoutes)\n\n// The type',
        ),
    )
    await mkdir(join(system, 'services/loans/src/modules/loans'), { recursive: true })
    await writeFile(
      join(system, 'services/loans/src/modules/loans/loans.routes.ts'),
      `import { routes } from 'temenos'
import { service } from 'temenos/services'
import type { App as CatalogApp } from '../../../../catalog/src/app'

const catalog = service<CatalogApp>('catalog')

export const loanRoutes = routes('/loans', { public: true }).get('/book/:id', async ({ params }) => {
  const { data, error } = await catalog.books({ id: params.id }).get()
  if (error) throw error
  return { title: data.title }
})
`,
    )
    await writeFile(
      join(system, 'services/loans/src/app.ts'),
      (await read(system, 'services/loans/src/app.ts'))
        .replace(
          "import { createApp } from 'temenos'",
          "import { createApp } from 'temenos'\nimport { loanRoutes } from './modules/loans/loans.routes'",
        )
        .replace('})\n\n// The type', '})\n  .use(loanRoutes)\n\n// The type'),
    )
  })

  it('tmn dev --all runs every service with one prefixed log, and loans reaches catalog', async () => {
    // without the .env tmn new system wrote, dev --all makes a secret for the run
    await rm(join(system, '.env'), { force: true })
    const child = Bun.spawn(['bun', CLI, 'dev', '--all', '--cwd', system], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, NODE_ENV: 'development', SERVICE_SECRET: '' },
    })
    let log = ''
    const reading = (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of child.stderr as ReadableStream<Uint8Array>)
        log += decoder.decode(chunk)
    })()
    try {
      await waitForServer(`http://localhost:${ports.catalog}/health`)
      await waitForServer(`http://localhost:${ports.loans}/health`)
      const answer = await fetch(`http://localhost:${ports.loans}/loans/book/b1`)
      expect(answer.status).toBe(200)
      expect(await answer.json()).toEqual({ title: 'The Dispossessed' })
      // the internal route of catalog refuses a call that is not from a service
      const direct = await fetch(`http://localhost:${ports.catalog}/internal/books/b1/reserve`, {
        method: 'POST',
      })
      expect(direct.status).toBe(401)
    } finally {
      child.kill('SIGINT')
      await child.exited
      await reading
    }
    expect(log).toContain('No SERVICE_SECRET')
    expect(log).toMatch(/\[catalog\] .*listening/)
    expect(log).toMatch(/\[loans\s*\] .*listening/)
    expect(log).not.toContain('carry no service token')
    // one request id on both sides of the call
    const id = /\[loans\s*\] .*"requestId":"(\w+)".*"path":"\/loans\/book\/b1"/.exec(log)?.[1]
    expect(log).toMatch(new RegExp(`\\[catalog\\] .*"requestId":"${id}".*"path":"/books/b1"`))
  }, 60_000)

  it('tmn dev refuses a service that is not in the workspace', async () => {
    expect((await tmn(['dev', 'billing'], { cwd: system })).err).toContain(
      "'billing' is not a service",
    )
  })

  it('tmn doctor --system passes, and lists the internal routes', async () => {
    const r = await json(system, 'doctor', '--system')
    expect(r.ok).toBe(true)
    const byId = Object.fromEntries(r.data.checks.map((c: Json) => [c.id, c]))
    expect(byId.boundaries.status).toBe('ok')
    expect(byId['service-calls'].status).toBe('ok')
    expect(byId['service catalog'].status).toBe('ok')
    expect(r.data.internalRoutes).toEqual([
      'catalog: /internal/books (services/catalog/src/modules/books/books.routes.ts:3)',
    ])
  })

  it("tmn doctor --system fails on another service's tables and an unknown service", async () => {
    await mkdir(join(system, 'services/catalog/src/database'), { recursive: true })
    await writeFile(
      join(system, 'services/catalog/src/database/books.schema.ts'),
      'export const books = {}\n',
    )
    const bad = join(system, 'services/loans/src/modules/loans/bad.ts')
    await writeFile(
      bad,
      `import { books } from '../../../../catalog/src/database/books.schema'
import { bookRoutes } from '@lib-system/catalog/src/modules/books/books.routes'
import { service } from 'temenos/services'
export const billing = service('billing')
export { books, bookRoutes }
`,
    )
    try {
      const r = await json(system, 'doctor', '--system')
      expect(r.ok).toBe(false)
      expect(r.error.code).toBe('DOCTOR_FAILED')
      const byId = Object.fromEntries(r.error.details.checks.map((c: Json) => [c.id, c]))
      expect(byId.boundaries.status).toBe('error')
      expect(byId.boundaries.message).toContain("loans imports catalog's data")
      expect(byId.boundaries.message).toContain("loans imports catalog's code")
      expect(byId['service-calls'].message).toContain(
        "service('billing') is not in temenos.workspace.ts",
      )
    } finally {
      await rm(bad)
    }
  })
})
