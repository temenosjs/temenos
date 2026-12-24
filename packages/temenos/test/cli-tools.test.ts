import { afterAll, describe, expect, it } from 'bun:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describeEnv } from '../src/cli/describe-env'
import { dotenvFiles, readDotenv } from '../src/cli/dotenv'
import { PACKAGE_RANGE } from '../src/cli/range'
import { freePort, GENERATED, REPO, tempDir, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const SRC = join(REPO, 'packages/temenos/src')
const SECRET = 'fines-signing-secret-0123456789abcdef'

async function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
}

/** A small app with its own env and a plugin with env, importing the repository sources. */
async function app(extra: Record<string, string> = {}) {
  const dir = await tempDir('env')
  await write(dir, {
    'package.json': '{ "name": "loans-app", "private": true }',
    'temenos.config.ts': 'export default {}\n',
    'src/config/env.ts': `import { defineEnv, t } from '${SRC}/index'
export const env = defineEnv({
  LIBRARY_NAME: t.String(),
  FINE_PER_DAY: t.Numeric({ default: 5 }),
  BRANCHES: t.CommaList(t.String()),
  LOAN_MODE: t.Union([t.Literal('strict'), t.Literal('relaxed')], { default: 'strict' }),
  NOTES: t.Optional(t.String()),
  FINES_SECRET: t.String({ minLength: 32, secret: true }),
})
`,
    'src/fines.ts': `import { definePlugin, t } from '${SRC}/index'
export const fines = definePlugin({
  name: 'fines',
  env: { FINES_CURRENCY: t.String({ default: 'INR' }), FINES_API_KEY: t.String({ secret: true }) },
})
`,
    'src/app.ts': `import { createApp } from '${SRC}/index'
import { env } from './config/env'
import { fines } from './fines'
void env
export const app = createApp().use(fines())
`,
    ...extra,
  })
  return dir
}

const byName = (variables: readonly Json[]) =>
  Object.fromEntries(variables.map((v) => [v.name, v])) as Record<string, Json>

describe('dotenv files', () => {
  it('lists the files Bun loads, highest priority first, and reads them with Bun', async () => {
    const dir = await tempDir('dotenv')
    await write(dir, {
      '.env': 'BOOK=\'a$b\' # shelf\nexport MEMBER="m"\n',
      '.env.local': 'BOOK=local\n',
      '.env.development': 'BOOK=dev\n',
      '.env.test': 'BOOK=test\n',
    })
    expect(dotenvFiles(dir, undefined).map((f) => f.slice(dir.length + 1))).toEqual([
      '.env.local',
      '.env.development',
      '.env',
    ])
    expect(dotenvFiles(dir, 'test').map((f) => f.slice(dir.length + 1))).toEqual([
      '.env.test',
      '.env',
    ])
    expect(await readDotenv(join(dir, '.env'))).toEqual({ BOOK: 'a', MEMBER: 'm' })
  })
})

describe('describeEnv()', () => {
  it('lists app and plugin variables with owner, type, default, source; secrets have no value', async () => {
    const dir = await app({
      '.env': `LIBRARY_NAME=City Library\nBRANCHES=north,south\nFINES_SECRET=${SECRET}\nFINE_PER_DAY=7\n`,
      '.env.local': 'FINE_PER_DAY=9\nFINES_API_KEY=key-123\n',
    })
    const env = await describeEnv(dir, { nodeEnv: 'development' })
    expect(env.loaded).toBe(true)
    expect(env.files.map((f) => f.slice(dir.length + 1))).toEqual(['.env.local', '.env'])
    const v = byName(env.variables)
    expect(Object.keys(v)).toEqual([
      'LIBRARY_NAME',
      'FINE_PER_DAY',
      'BRANCHES',
      'LOAN_MODE',
      'NOTES',
      'FINES_SECRET',
      'FINES_CURRENCY',
      'FINES_API_KEY',
    ])
    expect(v.LIBRARY_NAME).toMatchObject({
      owner: 'app',
      type: 'string',
      required: true,
      value: 'City Library',
      source: '.env',
      valid: true,
    })
    expect(v.FINE_PER_DAY).toMatchObject({
      type: 'number',
      default: 5,
      required: false,
      value: '9',
      source: '.env.local',
    })
    expect(v.BRANCHES).toMatchObject({ type: 'list' })
    expect(v.LOAN_MODE).toMatchObject({
      type: 'enum',
      values: ['strict', 'relaxed'],
      source: 'default',
      set: false,
    })
    expect(v.NOTES).toMatchObject({ required: false, source: 'unset', valid: true })
    expect(v.FINES_SECRET).toMatchObject({ secret: true, set: true, source: '.env' })
    expect(v.FINES_SECRET.value).toBeUndefined()
    expect(v.FINES_CURRENCY).toMatchObject({ owner: 'fines', default: 'INR', source: 'default' })
    expect(v.FINES_API_KEY).toMatchObject({ owner: 'fines', secret: true, source: '.env.local' })
    expect(v.FINES_API_KEY.value).toBeUndefined()
    const text = JSON.stringify(env)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('key-123')
  }, 30_000)

  it('collects an invalid environment instead of exiting, and checks proposed values', async () => {
    const dir = await app({ '.env': 'FINE_PER_DAY=lots\nFINES_SECRET=short\n' })
    const env = await describeEnv(dir, { nodeEnv: 'development' })
    expect(env.loaded).toBe(true)
    const v = byName(env.variables)
    expect(v.LIBRARY_NAME).toMatchObject({ valid: false, problem: 'LIBRARY_NAME is required' })
    expect(v.FINE_PER_DAY.valid).toBe(false)
    expect(v.FINE_PER_DAY.problem).toContain("got 'lots'")
    expect(v.FINES_SECRET).toMatchObject({
      valid: false,
      problem: 'FINES_SECRET is invalid (value hidden)',
    })
    expect(v.FINES_API_KEY.valid).toBe(false)

    const checked = byName(
      (
        await describeEnv(dir, {
          values: {
            LIBRARY_NAME: 'Town',
            FINE_PER_DAY: '3',
            FINES_SECRET: SECRET,
            FINES_API_KEY: 'k',
          },
        })
      ).variables,
    )
    for (const name of ['LIBRARY_NAME', 'FINE_PER_DAY', 'FINES_SECRET', 'FINES_API_KEY'])
      expect(checked[name].valid).toBe(true)
    expect(checked.BRANCHES.valid).toBe(false)
  }, 30_000)

  it('reports variables declared before an app that fails to load for another reason', async () => {
    const dir = await app({
      'src/app.ts': `import { env } from './config/env'\nvoid env\nthrow new Error('shelves missing')\n`,
    })
    const env = await describeEnv(dir, { nodeEnv: 'development' })
    expect(env.loaded).toBe(false)
    expect(env.error).toContain('shelves missing')
    expect(env.variables.map((v) => v.name)).toContain('FINE_PER_DAY')
  }, 30_000)
})

const TOOL = (
  name: string,
  command: string,
) => `import { defineTool, defineCommand } from '${SRC}/cli/index'
export default defineTool((options: { greeting?: string }) => ({
  name: '${name}',
  commands: [defineCommand({ name: '${command}', summary: 'Say hello to members', run: (ctx) => { ctx.print(options.greeting ?? 'hello'); return { greeting: options.greeting ?? 'hello', args: ctx.args } } })],
}))
`

describe('project tools (temenos.config.ts tools)', () => {
  it('adds top-level commands with the options from the config', async () => {
    const dir = await app({
      'tools/desk.ts': TOOL('desk', 'greet'),
      'temenos.config.ts':
        "export default { tools: [['./tools/desk.ts', { greeting: 'welcome' }]] }\n",
    })
    const r = await tmn(['greet', 'member-1', '--json'], { cwd: dir })
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      data: { greeting: 'welcome', args: ['member-1'] },
    })
    // the plain command list reads nothing of the project; the command's own help does
    const help = await tmn(['--help'], { cwd: dir })
    expect(help.out).not.toContain('greet')
    expect(help.out).toContain("'tmn <name> --help' inside the project")
    expect((await tmn(['greet', '--help'], { cwd: dir })).out).toContain('Usage: tmn greet')
  }, 30_000)

  it('loads a tool installed as an ESM-only package (exports with "import" only)', async () => {
    const dir = await app({
      'node_modules/@temenosjs/loan-desk/package.json': JSON.stringify({
        name: '@temenosjs/loan-desk',
        type: 'module',
        exports: { '.': { import: './dist/index.ts' } },
      }),
      'node_modules/@temenosjs/loan-desk/dist/index.ts': TOOL('loan-desk', 'desk'),
      'temenos.config.ts': "export default { tools: ['@temenosjs/loan-desk'] }\n",
    })
    const r = JSON.parse((await tmn(['desk', 'member-1', '--json'], { cwd: dir })).out)
    expect(r).toEqual({ ok: true, data: { greeting: 'hello', args: ['member-1'] } })
  }, 30_000)

  it('skips a tool that is not installed, and says so for an unknown command', async () => {
    const dir = await app({
      'temenos.config.ts': "export default { tools: ['@temenosjs/not-installed'] }\n",
    })
    const r = JSON.parse((await tmn(['greet', '--json'], { cwd: dir })).out)
    expect(r.error.code).toBe('USAGE')
    expect(r.error.message).toContain('@temenosjs/not-installed')
    // built-in commands are not affected
    expect((await tmn(['--version'], { cwd: dir })).code).toBe(0)
  }, 30_000)

  it('refuses a clash with a built-in command, another tool, or a package that is not a tool', async () => {
    const builtIn = await app({
      'tools/desk.ts': TOOL('desk', 'routes'),
      'temenos.config.ts': "export default { tools: ['./tools/desk.ts'] }\n",
    })
    expect(JSON.parse((await tmn(['greet', '--json'], { cwd: builtIn })).out).error.code).toBe(
      'CONFIG_INVALID',
    )
    const twice = await app({
      'tools/a.ts': TOOL('a', 'greet'),
      'tools/b.ts': TOOL('b', 'greet'),
      'temenos.config.ts': "export default { tools: ['./tools/a.ts', './tools/b.ts'] }\n",
    })
    const clash = JSON.parse((await tmn(['greet', '--json'], { cwd: twice })).out)
    expect(clash.error.code).toBe('CONFIG_INVALID')
    expect(clash.error.message).toContain('./tools/a.ts')
    const notTool = await app({
      'tools/x.ts': 'export default () => ({ name: "x" })\n',
      'temenos.config.ts': "export default { tools: ['./tools/x.ts'] }\n",
    })
    expect(JSON.parse((await tmn(['greet', '--json'], { cwd: notTool })).out).error.code).toBe(
      'CONFIG_INVALID',
    )
    const bad = await app({ 'temenos.config.ts': 'export default { tools: [42] }\n' })
    expect(JSON.parse((await tmn(['greet', '--json'], { cwd: bad })).out).error.code).toBe(
      'CONFIG_INVALID',
    )
  }, 30_000)
})

describe('tmn dev with a tool', () => {
  it('runs the dev hook; restart() starts the app again with the new .env.local; cleanup runs on stop', async () => {
    const port = freePort()
    const dir = await app({
      '.env.local': 'LIBRARY_NAME=first\n',
      'src/main.ts': `Bun.serve({ port: ${port}, fetch: () => new Response(process.env.LIBRARY_NAME ?? 'none') })\n`,
      'tools/desk.ts': `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '${SRC}/cli/index'
export default defineTool(() => ({
  name: 'desk',
  dev(ctx) {
    const timer = setInterval(() => {
      const file = join(ctx.root, 'go')
      try { require('node:fs').statSync(file) } catch { return }
      require('node:fs').rmSync(file)
      writeFileSync(join(ctx.root, '.env.local'), 'LIBRARY_NAME=second\\n')
      void ctx.restart('the library was renamed')
    }, 50)
    return () => { clearInterval(timer); writeFileSync(join(ctx.root, 'stopped'), 'yes') }
  },
}))
`,
      'temenos.config.ts': "export default { tools: ['./tools/desk.ts'] }\n",
    })
    const child = Bun.spawn(['bun', join(SRC, 'cli/bin.ts'), 'dev'], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, NODE_ENV: 'development' },
    })
    const text = async () =>
      fetch(`http://127.0.0.1:${port}/`).then(
        (r) => r.text(),
        () => '',
      )
    const waitFor = async (want: string) => {
      for (let i = 0; i < 200; i++) {
        if ((await text()) === want) return want
        await Bun.sleep(50)
      }
      return text()
    }
    try {
      expect(await waitFor('first')).toBe('first')
      await writeFile(join(dir, 'go'), '')
      expect(await waitFor('second')).toBe('second')
    } finally {
      child.kill('SIGTERM')
      await child.exited
    }
    const err = await new Response(child.stderr).text()
    expect(err).toContain('Restarting the app: the library was renamed')
    expect(await Bun.file(join(dir, 'stopped')).exists()).toBe(true)
  }, 60_000)
})

describe('tmn add devtools', () => {
  it('adds a devDependency and a tools entry, makes .env.local ignored, and removes them again', async () => {
    const dir = await app({
      'temenos.config.ts': `import { defineProjectConfig } from '${SRC}/cli/index'\n\nexport default defineProjectConfig({\n  validation: 'typebox',\n})\n`,
      '.gitignore': 'node_modules\n.env\n',
    })
    // its own repository, so the folder above (this repository) does not decide what is ignored
    Bun.spawnSync(['git', 'init', '-q'], { cwd: dir })
    const r = JSON.parse(
      (await tmn(['add', 'devtools', '--yes', '--no-install', '--json'], { cwd: dir })).out,
    )
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ tool: true, applied: true, package: '@temenosjs/devtools' })
    const pkg = JSON.parse(await Bun.file(join(dir, 'package.json')).text())
    expect(pkg.devDependencies['@temenosjs/devtools']).toBe(PACKAGE_RANGE)
    expect(pkg.dependencies['@temenosjs/devtools']).toBeUndefined()
    expect(await Bun.file(join(dir, 'temenos.config.ts')).text()).toBe(
      `import { defineProjectConfig } from '${SRC}/cli/index'\n\nexport default defineProjectConfig({\n  validation: 'typebox',\n  tools: ['@temenosjs/devtools'],\n})\n`,
    )
    expect(await Bun.file(join(dir, '.gitignore')).text()).toBe('node_modules\n.env\n.env.local\n')
    expect(
      JSON.parse(
        (await tmn(['add', 'devtools', '--yes', '--no-install', '--json'], { cwd: dir })).out,
      ).error.code,
    ).toBe('ALREADY_ADDED')

    const removed = JSON.parse(
      (await tmn(['remove', 'devtools', '--yes', '--no-install', '--json'], { cwd: dir })).out,
    )
    expect(removed.ok).toBe(true)
    expect(await Bun.file(join(dir, 'temenos.config.ts')).text()).toBe(
      `import { defineProjectConfig } from '${SRC}/cli/index'\n\nexport default defineProjectConfig({\n  validation: 'typebox',\n})\n`,
    )
    expect(
      JSON.parse(await Bun.file(join(dir, 'package.json')).text()).devDependencies[
        '@temenosjs/devtools'
      ],
    ).toBeUndefined()
  }, 30_000)
})

describe('tmn add react-email', () => {
  it('adds React Email to the app, JSX to tsconfig and the tool; remove keeps what templates use', async () => {
    const dir = await app({
      'temenos.config.ts': `import { defineProjectConfig } from '${SRC}/cli/index'\n\nexport default defineProjectConfig({})\n`,
      'tsconfig.json': '{\n  "compilerOptions": { "strict": true }\n}\n',
      '.gitignore': 'node_modules\n',
    })
    await Bun.write(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'loans', dependencies: { react: '^19.1.0' } }),
    )
    const r = JSON.parse(
      (await tmn(['add', 'react-email', '--yes', '--no-install', '--json'], { cwd: dir })).out,
    )
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ tool: true, applied: true, package: '@temenosjs/react-email' })
    const pkg = JSON.parse(await Bun.file(join(dir, 'package.json')).text())
    expect(pkg.devDependencies).toEqual({
      '@temenosjs/react-email': PACKAGE_RANGE,
      '@types/react': '^19.0.0',
    })
    // react was there already: it keeps its range
    expect(pkg.dependencies).toEqual({
      '@react-email/render': '^2.3.0',
      react: '^19.1.0',
      'react-dom': '^19.0.0',
      'react-email': '^6.11.0',
    })
    const tsconfig = JSON.parse(await Bun.file(join(dir, 'tsconfig.json')).text())
    expect(tsconfig.compilerOptions).toEqual({ strict: true, jsx: 'react-jsx' })
    expect(await Bun.file(join(dir, 'temenos.config.ts')).text()).toContain(
      "tools: ['@temenosjs/react-email']",
    )
    // it writes no .env.local, so .gitignore is left alone
    expect(await Bun.file(join(dir, '.gitignore')).text()).toBe('node_modules\n')

    const removed = JSON.parse(
      (await tmn(['remove', 'react-email', '--yes', '--no-install', '--json'], { cwd: dir })).out,
    )
    expect(removed.ok).toBe(true)
    expect(removed.data.notes.join(' ')).toContain('kept react-email')
    const after = JSON.parse(await Bun.file(join(dir, 'package.json')).text())
    expect(after.devDependencies['@temenosjs/react-email']).toBeUndefined()
    expect(after.dependencies['react-email']).toBe('^6.11.0')
  }, 30_000)

  it('leaves a tsconfig with comments alone and says what to add', async () => {
    const dir = await app({
      'temenos.config.ts': `import { defineProjectConfig } from '${SRC}/cli/index'\n\nexport default defineProjectConfig({})\n`,
      'tsconfig.json': '{\n  // strict\n  "compilerOptions": { "strict": true }\n}\n',
    })
    const r = JSON.parse(
      (await tmn(['add', 'react-email', '--yes', '--no-install', '--json'], { cwd: dir })).out,
    )
    expect(r.data.notes.join(' ')).toContain('"jsx": "react-jsx"')
    expect(await Bun.file(join(dir, 'tsconfig.json')).text()).toContain('// strict')
  }, 30_000)
})
