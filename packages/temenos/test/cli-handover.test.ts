import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { projectCli } from '../src/cli/handover'
import { TEMENOS_VERSION } from '../src/version'

const BIN = join(import.meta.dir, '../src/cli/bin.ts')
let root: string
let app: string

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tmn-handover-')))
  app = join(root, 'library-api')
  const pkg = join(app, 'node_modules/temenos')
  mkdirSync(join(pkg, 'dist/cli'), { recursive: true })
  mkdirSync(join(app, 'src/modules'), { recursive: true })
  // the project root: its package.json lists temenos
  writeFileSync(join(app, 'package.json'), JSON.stringify({ dependencies: { temenos: '^1' } }))
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'temenos', type: 'module', bin: { tmn: './dist/cli/bin.js' } }),
  )
  // the app's own copy: says what it was asked, and exits with its own code
  writeFileSync(
    join(pkg, 'dist/cli/bin.js'),
    "console.log('app copy', JSON.stringify(process.argv.slice(2)))\nprocess.exitCode = 3\n",
  )
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

function run(cwd: string, ...args: string[]) {
  const r = Bun.spawnSync(['bun', BIN, ...args], { cwd })
  return { out: r.stdout.toString().trim(), err: r.stderr.toString(), code: r.exitCode }
}

describe("a global tmn runs the app's own copy", () => {
  it('hands over the arguments and keeps the exit code', () => {
    expect(run(app, 'routes', '--json')).toEqual({
      out: 'app copy ["routes","--json"]',
      err: '',
      code: 3,
    })
  })

  it('finds it from a folder below, and from --cwd', () => {
    expect(run(join(app, 'src/modules'), 'doctor').code).toBe(3)
    expect(run(root, 'doctor', '--cwd', 'library-api').code).toBe(3)
    expect(run(root, 'doctor', '--cwd=library-api').code).toBe(3)
  })

  it('does the work itself outside a project, and for tmn new', () => {
    expect(run(root, '--version')).toMatchObject({ out: TEMENOS_VERSION, code: 0 })
    const made = run(app, 'new', 'shelf', '--database', 'none', '--auth', 'none', '--yes')
    expect(made.out).toContain('Created shelf')
  })

  it('does the work itself when the project has this very copy, also through a link', () => {
    const linked = join(root, 'linked')
    mkdirSync(join(linked, 'node_modules'), { recursive: true })
    writeFileSync(
      join(linked, 'package.json'),
      JSON.stringify({ devDependencies: { temenos: '^1' } }),
    )
    const own = join(app, 'node_modules/temenos')
    symlinkSync(own, join(linked, 'node_modules/temenos'))
    expect(projectCli(['routes'], linked, own)).toBeUndefined()
    expect(projectCli(['routes'], linked, root)).toBe(
      pathToFileURL(join(own, 'dist/cli/bin.js')).href,
    )
  })

  it('does the work itself when the installed copy has no command file', () => {
    const broken = join(root, 'broken')
    mkdirSync(join(broken, 'node_modules/temenos'), { recursive: true })
    writeFileSync(join(broken, 'node_modules/temenos/package.json'), '{"name":"temenos"}')
    writeFileSync(join(broken, 'package.json'), JSON.stringify({ dependencies: { temenos: '^1' } }))
    expect(run(broken, '--version').out).toBe(TEMENOS_VERSION)
  })
})
