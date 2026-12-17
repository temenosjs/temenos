// MICROSERVICES §14 / M7: tmn extract moves a module of an app into a new service of the system,
// after checking nothing else uses its tables or internals, and writes the data migration plan.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseWorkspace } from '../src/cli/workspace'
import { exec, GENERATED, linkToRepo, read, tmn, typecheck } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const json = async (cwd: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd })).out) as Json

let system: string
let library: string

beforeAll(async () => {
  await mkdir(GENERATED, { recursive: true })
  await rm(join(GENERATED, 'extract-system'), { recursive: true, force: true })
  expect((await json(GENERATED, 'new', 'system', 'extract-system', '--no-git')).ok).toBe(true)
  system = join(GENERATED, 'extract-system')
  const made = await json(
    system,
    'gen',
    'service',
    'library',
    '--database',
    'sqlite',
    '--auth',
    'none',
    '--queue',
    'none',
    '--yes',
  )
  expect(made.ok).toBe(true)
  library = join(system, 'services/library')
  await linkToRepo(library)
  // the monolith: fines (a table and its routes) and loans, which uses fines
  expect((await json(library, 'gen', 'resource', 'fines')).ok).toBe(true)
  expect((await json(library, 'gen', 'module', 'loans')).ok).toBe(true)
}, 120_000)
afterAll(async () => {
  await rm(join(GENERATED, 'extract-system'), { recursive: true, force: true })
})

const loansService = (body: string) =>
  writeFile(join(library, 'src/modules/loans/loans.service.ts'), body)

describe('tmn extract', () => {
  it('stops when another module reads the tables, and says what to change', async () => {
    await loansService(`import { db } from '../../database/db'
import { fines } from '../fines/fines.schema'

export const loanService = {
  async finesOwed() {
    return db.select().from(fines)
  },
}
`)
    const r = await json(library, 'extract', 'fines', '--check')
    expect(r.ok).toBe(false)
    expect(r.error.code).toBe('BOUNDARY')
    const again = await tmn(['extract', 'fines', '--check'], { cwd: library })
    expect(again.out).toContain('modules/loans/loans.service.ts')
    expect(again.out).toContain('uses the tables of')
  })

  it('reports the calls into the module that become service calls, and moves nothing with --check', async () => {
    await loansService(`import { fineService } from '../fines/fines.service'

export const loanService = {
  async finesOwed() {
    return fineService.list({})
  },
}
`)
    const r = await json(library, 'extract', 'fines', '--check')
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ module: 'fines', moved: false, blocking: [] })
    expect(r.data.tables).toEqual(['fines'])
    expect(r.data.serviceCalls[0].file).toBe('modules/loans/loans.service.ts')
    expect(existsSync(join(system, 'services/fines'))).toBe(false)
  })

  it('moves the module into a new service that builds and passes its own test, with the plan', async () => {
    const r = await json(library, 'extract', 'fines')
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({
      module: 'fines',
      service: 'fines',
      path: 'services/fines',
      moved: true,
    })
    const dir = join(system, 'services/fines')
    for (const file of ['fines.schema.ts', 'fines.service.ts', 'fines.routes.ts', 'fines.test.ts'])
      expect(await read(dir, `src/modules/fines/${file}`)).toBe(
        await read(library, `src/modules/fines/${file}`),
      )
    expect(await read(dir, 'src/app.ts')).toContain("service: { name: 'fines' }")
    expect(await read(dir, 'src/app.ts')).toContain('.use(finesRoutes)')
    expect(await read(dir, 'src/database/schema.ts')).toContain('fines')
    const workspace = parseWorkspace(
      join(system, 'temenos.workspace.ts'),
      await read(system, 'temenos.workspace.ts'),
    )
    expect(Object.keys(workspace.services)).toEqual(['library', 'fines'])
    const plan = await read(dir, 'EXTRACTED.md')
    expect(plan).toContain('- `fines`')
    expect(plan).toContain('modules/loans/loans.service.ts')
    expect(plan).toContain('tmn never moves data')
    // the monolith is left as it was until the cut-over
    expect(existsSync(join(library, 'src/modules/fines/fines.schema.ts'))).toBe(true)

    await linkToRepo(dir)
    const types = await typecheck(dir)
    expect(types.text.trim()).toBe('')
    expect(types.code).toBe(0)
    // its own database, not a DATABASE_URL another test file left in this process
    const tests = await exec(['bun', 'test'], dir, { DATABASE_URL: ':memory:' })
    if (tests.code !== 0) console.log(tests.text)
    expect(tests.code).toBe(0)
  }, 180_000)

  it('refuses a module that is not there, a bad target and a second run', async () => {
    expect((await json(library, 'extract', 'nope')).error.code).toBe('NOT_FOUND')
    expect((await json(library, 'extract', 'loans', '--to', 'apps/loans')).error.code).toBe('USAGE')
    expect((await json(library, 'extract', 'fines')).error.code).toBe('EXISTS')
    expect((await json(library, 'extract')).error.code).toBe('USAGE')
  }, 60_000)
})
