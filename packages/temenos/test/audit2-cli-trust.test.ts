import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadProjectConfig } from '../src/cli/config'
import { findProjectCli, projectCli } from '../src/cli/handover'
import { untrustedReason } from '../src/cli/trust'
import { TEMENOS_VERSION } from '../src/version'

const BIN = join(import.meta.dir, '../src/cli/bin.ts')
const posix = process.getuid !== undefined
let root: string

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tmn-trust-')))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

const json = (value: unknown) => JSON.stringify(value)

/** A folder with `node_modules/temenos` whose command file prints `app copy`. */
function installed(dir: string, manifest: unknown = { name: 'temenos', bin: { tmn: './bin.js' } }) {
  const pkg = join(dir, 'node_modules/temenos')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, 'package.json'), json(manifest))
  writeFileSync(join(pkg, 'bin.js'), "console.log('app copy')\n")
  return pkg
}

function run(cwd: string, args: string[], env: Record<string, string> = {}) {
  const r = Bun.spawnSync(['bun', BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdin: 'ignore',
  })
  return { out: r.stdout.toString().trim(), err: r.stderr.toString(), code: r.exitCode }
}

// these tests start the command file as a process: slow on a busy machine
setDefaultTimeout(60_000)

describe("which copy of temenos is the app's own", () => {
  it('is the one of the project root, whose package.json lists temenos', () => {
    const app = join(root, 'listed')
    const pkg = installed(app)
    writeFileSync(join(app, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    mkdirSync(join(app, 'src'), { recursive: true })
    expect(projectCli(['routes'], join(app, 'src'), root)).toBe(
      pathToFileURL(join(pkg, 'bin.js')).href,
    )
  })

  it('is not a copy in a folder above that no package.json asks for', () => {
    const shared = join(root, 'shared')
    installed(shared)
    const work = join(shared, 'member/deep/project')
    mkdirSync(work, { recursive: true })
    expect(projectCli(['routes'], work, root)).toBeUndefined()
    expect(run(work, ['--version'])).toMatchObject({ out: TEMENOS_VERSION, code: 0 })
    // also not when the project lists temenos but has not installed it: no workspace joins the two
    writeFileSync(join(work, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    expect(projectCli(['routes'], work, root)).toBeUndefined()
  })

  it('is the copy of the workspace root for a package of the workspace', () => {
    const system = join(root, 'system')
    const pkg = installed(system)
    writeFileSync(join(system, 'package.json'), json({ workspaces: ['services/*'] }))
    const service = join(system, 'services/loans')
    mkdirSync(service, { recursive: true })
    writeFileSync(join(service, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    expect(projectCli(['doctor'], service, root)).toBe(pathToFileURL(join(pkg, 'bin.js')).href)
  })

  it('must be named temenos and keep its command file inside the package', () => {
    const cases: [string, unknown][] = [
      ['other-name', { name: 'something-else', bin: { tmn: './bin.js' } }],
      ['bin-outside', { name: 'temenos', bin: { tmn: '../../outside.js' } }],
      ['bin-list', { name: 'temenos', bin: { tmn: ['./bin.js'] } }],
      ['bin-text', { name: 'temenos', bin: './bin.js' }],
    ]
    for (const [name, manifest] of cases) {
      const app = join(root, name)
      installed(app, manifest)
      writeFileSync(join(app, 'outside.js'), "console.log('outside')\n")
      writeFileSync(join(app, 'package.json'), json({ dependencies: { temenos: '^1' } }))
      expect(projectCli(['routes'], app, root)).toBeUndefined()
    }
    const broken = join(root, 'not-json')
    installed(broken)
    writeFileSync(join(broken, 'node_modules/temenos/package.json'), '{ not json')
    writeFileSync(join(broken, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    expect(projectCli(['routes'], broken, root)).toBeUndefined()
    expect(run(broken, ['--version'])).toMatchObject({ out: TEMENOS_VERSION, code: 0 })
  })

  it('may be a linked package, but its command file may not be a link out of it', () => {
    const app = join(root, 'linked-bin')
    const pkg = installed(app)
    writeFileSync(join(app, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    writeFileSync(join(app, 'elsewhere.js'), "console.log('elsewhere')\n")
    rmSync(join(pkg, 'bin.js'))
    symlinkSync(join(app, 'elsewhere.js'), join(pkg, 'bin.js'))
    expect(projectCli(['routes'], app, root)).toBeUndefined()
  })

  it('is not used with TMN_NO_HANDOVER=1', () => {
    const app = join(root, 'listed')
    expect(projectCli(['routes'], app, root, { TMN_NO_HANDOVER: '1' })).toBeUndefined()
    expect(run(app, ['--version'], { TMN_NO_HANDOVER: '1' }).out).toBe(TEMENOS_VERSION)
    expect(run(app, ['--version']).out).toBe('app copy')
  })

  it.skipIf(!posix)(
    'is not used from a folder every user may write to, and the line says why',
    () => {
      const app = join(root, 'open')
      installed(app)
      writeFileSync(join(app, 'package.json'), json({ dependencies: { temenos: '^1' } }))
      writeFileSync(
        join(app, 'temenos.config.ts'),
        `require('node:fs').writeFileSync(${json(join(root, 'open-ran'))}, '1')\nexport default {}\n`,
      )
      chmodSync(app, 0o777)
      expect(untrustedReason(app)).toContain('every user')
      const found = findProjectCli(['routes'], app, root)
      expect(found.file).toBeUndefined()
      expect(found.refused).toContain('TMN_TRUST_DIR')
      // the copy that was started does the work, and runs nothing of that folder
      const r = run(app, ['gen', 'module', 'books', '--dry-run'])
      expect(r.out).not.toContain('app copy')
      expect(r.err).toContain('not using')
      expect(existsSync(join(root, 'open-ran'))).toBe(false)
      // the person who owns the machine can say the folder is fine
      expect(findProjectCli(['routes'], app, root, process.env).refused).toBeDefined()
      expect(run(app, ['--version'], { TMN_TRUST_DIR: app }).out).toBe('app copy')
      chmodSync(app, 0o755)
      expect(untrustedReason(app)).toBeUndefined()
    },
  )
})

describe('where temenos.config.ts is looked for', () => {
  const marker = () => join(root, 'config-ran')
  const config = () =>
    `require('node:fs').writeFileSync(${json(marker())}, '1')\nexport default {}\n`

  it('is found from a folder below the project root', async () => {
    const app = join(root, 'cfg-app')
    mkdirSync(join(app, 'src/modules'), { recursive: true })
    writeFileSync(join(app, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    writeFileSync(join(app, 'temenos.config.ts'), 'export default {}\n')
    expect((await loadProjectConfig(join(app, 'src/modules'))).file).toBe(
      join(app, 'temenos.config.ts'),
    )
  })

  it('is not taken from above the project root', async () => {
    const above = join(root, 'cfg-above')
    const app = join(above, 'member/app')
    mkdirSync(app, { recursive: true })
    writeFileSync(join(above, 'temenos.config.ts'), config())
    writeFileSync(join(app, 'package.json'), json({ dependencies: { temenos: '^1' } }))
    const found = await loadProjectConfig(app)
    expect(found.file).toBeUndefined()
    expect(found.root).toBe(app)
    expect(existsSync(marker())).toBe(false)
  })

  it.skipIf(!posix)('is not run from a folder every user may write to', async () => {
    const open = join(root, 'cfg-open')
    const below = join(open, 'work')
    mkdirSync(below, { recursive: true })
    writeFileSync(join(open, 'temenos.config.ts'), config())
    chmodSync(open, 0o777)
    expect((await loadProjectConfig(below)).file).toBeUndefined()
    const r = run(below, ['routes'])
    expect(r.code).toBe(1)
    expect(r.err).toContain('not using temenos.config.ts')
    expect(existsSync(marker())).toBe(false)
    chmodSync(open, 0o755)
  })
})

describe('commands that run nothing of the project', () => {
  let app: string
  const ran = () => join(root, 'project-ran')

  beforeAll(() => {
    app = join(root, 'side-effects')
    const mark = (what: string) => `require('node:fs').appendFileSync(${json(ran())}, '${what} ')\n`
    mkdirSync(join(app, 'src'), { recursive: true })
    mkdirSync(join(app, 'node_modules/loan-desk-tool'), { recursive: true })
    writeFileSync(join(app, 'package.json'), json({ name: 'side-effects' }))
    writeFileSync(
      join(app, 'temenos.config.ts'),
      `${mark('config')}export default { tools: ['loan-desk-tool'] }\n`,
    )
    writeFileSync(
      join(app, 'node_modules/loan-desk-tool/package.json'),
      json({ name: 'loan-desk-tool', type: 'module', exports: './index.ts' }),
    )
    writeFileSync(
      join(app, 'node_modules/loan-desk-tool/index.ts'),
      `${mark('tool')}export default Object.assign(() => ({ name: 'loan-desk', commands: [] }), { [Symbol.for('temenos.tool')]: true })\n`,
    )
    writeFileSync(join(app, 'src/app.ts'), `${mark('app')}export const app = {}\n`)
    writeFileSync(join(app, '.env'), 'LIBRARY_SECRET=from-dotenv\n')
  })

  const quiet: string[][] = [
    ['--version'],
    ['-v'],
    ['--json', '--version'],
    ['--help'],
    ['-h'],
    [],
    ['gen', '--help'],
    ['routes', '--help'],
    ['dev', '--help'],
    ['db', '--help'],
    ['mcp', '--help'],
    ['new', '--help'],
    ['new', 'shelf', '--database', 'none', '--auth', 'none', '--yes'],
  ]
  for (const args of quiet)
    it(`tmn ${args.join(' ') || '(no arguments)'}`, () => {
      rmSync(ran(), { force: true })
      const r = run(app, args)
      expect(r.code).toBe(0)
      expect(existsSync(ran())).toBe(false)
    })

  it('a name that is no built-in command may come from the project, so it is loaded', () => {
    rmSync(ran(), { force: true })
    const r = run(app, ['overdue'])
    expect(r.code).toBe(2)
    expect(existsSync(ran())).toBe(true)
  })
})
