import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TOOLS } from '../src/cli/mcp/tools'
import { tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let root: string
let app: string
let other: string

const SCHEMA = "import { errors } from 'temenos'\n\nexport const FinesError = errors({})\n"

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tmn-paths-')))
  app = join(root, 'library-api')
  other = join(root, 'other-api')
  for (const dir of [app, other]) {
    mkdirSync(join(dir, 'src/modules/fines'), { recursive: true })
    writeFileSync(join(dir, 'temenos.config.ts'), 'export default {}\n')
    writeFileSync(join(dir, 'package.json'), '{"name":"library-api"}')
    for (const part of ['schema', 'service', 'routes'])
      writeFileSync(join(dir, `src/modules/fines/fines.${part}.ts`), SCHEMA)
  }
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

const argv = (name: string, args: Record<string, unknown>, cwd?: string) =>
  (TOOLS.find((t) => t.name === name) as (typeof TOOLS)[number]).argv(args, cwd)

describe('--module names a module of this project', () => {
  const outside = '../../../other-api/src/modules/fines/fines'

  for (const kind of [
    ['error', 'LIMIT_REACHED'],
    ['event', 'fine.paid'],
    ['job', 'send-reminder'],
  ] as const)
    it(`gen ${kind[0]} refuses a path and leaves the other project alone`, async () => {
      const r = await tmn(['gen', kind[0], kind[1], '--module', outside, '--json'], { cwd: app })
      expect(r.code).toBe(2)
      expect((JSON.parse(r.out) as Json).error.message).toContain(
        '--module is the name of a module',
      )
      expect(readFileSync(join(other, 'src/modules/fines/fines.schema.ts'), 'utf8')).toBe(SCHEMA)
    })

  it('refuses other things that are not names', async () => {
    for (const value of ['/etc/passwd', 'fines/../fines', 'Fines', 'fines ', '.', 'a\\b']) {
      const r = await tmn(['gen', 'error', 'LATE', '--module', value, '--json'], { cwd: app })
      expect(r.code).toBe(2)
    }
  })

  it('still says when a well-named module does not exist', async () => {
    const r = await tmn(['gen', 'error', 'LATE', '--module', 'loans', '--json'], { cwd: app })
    expect((JSON.parse(r.out) as Json).error.code).toBe('NO_MODULE')
  })
})

describe('the run_tests tool takes test files of the project', () => {
  it('passes files and name patterns below the project folder', () => {
    expect(argv('run_tests', { files: ['test/loans.test.ts', 'fines'] }, app)).toEqual([
      'test',
      'test/loans.test.ts',
      'fines',
    ])
    expect(argv('run_tests', {}, app)).toEqual(['test'])
  })

  it('refuses an absolute path, a path with .., and a link that leaves the project', () => {
    writeFileSync(join(other, 'elsewhere.test.ts'), '')
    symlinkSync(other, join(app, 'linked'))
    for (const file of [
      join(other, 'elsewhere.test.ts'),
      '../other-api/elsewhere.test.ts',
      'src/../../other-api/elsewhere.test.ts',
      'linked/elsewhere.test.ts',
      'C:\\elsewhere.test.ts',
    ])
      expect(() => argv('run_tests', { files: [file] }, app)).toThrow(/test files of this project/)
  })
})

describe('the name of a migration is a plain name', () => {
  it('refuses a path before any tool runs', async () => {
    for (const name of ['../../outside', 'a/b', 'a b', '', '.', 'x'.repeat(81)]) {
      const r = await tmn(['db', 'generate', '--name', name, '--json'], { cwd: app })
      const answer = JSON.parse(r.out) as Json
      // an empty value is refused by the flag parser or by the check, never passed on
      expect(answer.ok).toBe(false)
      if (name !== '') expect(answer.error.message).toContain("letters, digits, '_' and '-'")
    }
  })
})
