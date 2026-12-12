import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { betterAuth } from 'better-auth'
import { getAuthTables } from 'better-auth/db'
import { SQL } from 'bun'
import { getTableColumns } from 'drizzle-orm'
import { newCommand } from '../src/cli/commands/new'
import { createPrompter } from '../src/cli/prompts'
import { runCli } from '../src/cli/runner'
import { renderTemplate } from '../src/cli/templates'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const REPO = join(import.meta.dir, '../../..')
const GENERATED = join(import.meta.dir, '.generated')

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'temenos-new-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(GENERATED, { recursive: true, force: true })
})

describe('renderTemplate()', () => {
  const values = { database: 'postgres', auth: 'none', name: 'library-api' }

  it('keeps or drops blocks by answer, and never writes the marker lines', () => {
    const source = ['a', '// @if database=postgres', 'b', '// @else', 'c', '// @end', 'd'].join(
      '\n',
    )
    expect(renderTemplate(source, values)).toBe('a\nb\nd')
    expect(renderTemplate(source, { ...values, database: 'none' })).toBe('a\nc\nd')
  })

  it('supports != , nesting, and # comments', () => {
    const source = [
      '# @if auth!=none',
      'x',
      '# @if database=postgres',
      'y',
      '# @end',
      '# @end',
      'z',
    ].join('\n')
    expect(renderTemplate(source, values)).toBe('z')
    expect(renderTemplate(source, { ...values, auth: 'jwt' })).toBe('x\ny\nz')
    expect(renderTemplate(source, { ...values, auth: 'jwt', database: 'none' })).toBe('x\nz')
  })

  it('replaces {{name}}', () => {
    expect(renderTemplate('# {{name}} / {{ name }}', values)).toBe('# library-api / library-api')
  })

  it.each([
    ['an unknown answer', '// @if nope=1\nx\n// @end', /'nope'/],
    ['an unknown value', '{{missing}}', /\{\{missing\}\}/],
    ['an @if never closed', '// @if database=postgres\nx', /never closed/],
    ['an @end alone', 'x\n// @end', /@end without/],
    ['a second @else', '// @if database=postgres\n// @else\n// @else\n// @end', /@else without/],
    ['a condition it cannot read', '// @if database\n// @end', /cannot read/],
  ])('refuses %s', (_name, source, message) => {
    expect(() => renderTemplate(source, values)).toThrow(message)
  })
})

describe('createPrompter()', () => {
  const setup = (input: string[]) => {
    const stream = new PassThrough()
    const written: string[] = []
    const prompter = createPrompter(stream, (t) => void written.push(t))
    for (const line of input) stream.write(`${line}\n`)
    return { prompter, written, stream }
  }
  const choices = [{ value: 'a' }, { value: 'b', label: 'Bee' }, { value: 'c' }]

  it('takes a number, a name, or Enter for the default', async () => {
    const { prompter } = setup(['2', 'c', ''])
    expect(await prompter.select('Pick', choices, 'a')).toBe('b')
    expect(await prompter.select('Pick', choices, 'a')).toBe('c')
    expect(await prompter.select('Pick', choices, 'a')).toBe('a')
    prompter.close()
  })

  it('asks again after an answer that is not a choice', async () => {
    const { prompter, written } = setup(['9', 'zzz', '1'])
    expect(await prompter.select('Pick', choices, 'c')).toBe('a')
    expect(written.join('')).toContain("'9' is not one of the choices")
    expect(written.join('')).toContain('Bee')
    expect(written.join('')).toContain('(default)')
    prompter.close()
  })

  it('confirms with y/n and Enter', async () => {
    const { prompter } = setup(['y', 'no', '', 'maybe', 'n'])
    expect(await prompter.confirm('Ok?', false)).toBe(true)
    expect(await prompter.confirm('Ok?', true)).toBe(false)
    expect(await prompter.confirm('Ok?', true)).toBe(true)
    expect(await prompter.confirm('Ok?', true)).toBe(false)
    prompter.close()
  })

  it('answers with the defaults when the input ends', async () => {
    const { prompter, stream } = setup([])
    stream.end()
    expect(await prompter.select('Pick', choices, 'b')).toBe('b')
    expect(await prompter.confirm('Ok?', true)).toBe(true)
  })

  it('waits for a line that has not arrived yet', async () => {
    const { prompter, stream } = setup([])
    const answer = prompter.select('Pick', choices, 'a')
    await Bun.sleep(10)
    stream.write('c\n')
    expect(await answer).toBe('c')
    prompter.close()
  })
})

async function tmn(
  argv: string[],
  options: { tty?: boolean; input?: string[]; cwd?: string } = {},
) {
  const out: string[] = []
  const err: string[] = []
  const stdin = new PassThrough()
  for (const line of options.input ?? []) stdin.write(`${line}\n`)
  stdin.end()
  const code = await runCli(argv, {
    commands: [newCommand],
    version: '0.0.0',
    cwd: options.cwd ?? root,
    tty: options.tty ?? false,
    stdin,
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
  })
  return { code, out: out.join(''), err: err.join('') }
}
const read = (dir: string, path: string) => readFile(join(dir, path), 'utf8')
const data = (r: { out: string }) => JSON.parse(r.out).data as Json

describe('tmn new', () => {
  it('with no flags and no terminal creates the default app: Postgres, Better Auth, pg-boss, typebox, docs', async () => {
    const r = await tmn(['new', 'default-app', '--no-git', '--json'])
    expect(r.code).toBe(0)
    const d = data(r)
    expect(d.answers).toEqual({
      database: 'postgres',
      auth: 'better-auth',
      queue: 'pg-boss',
      cache: 'none',
      mail: 'none',
      validation: 'typebox',
      docs: 'yes',
    })
    expect(d.files).toEqual(
      expect.arrayContaining([
        '.env.example',
        '.gitignore',
        'package.json',
        'README.md',
        'temenos.config.ts',
        'tsconfig.json',
        'src/main.ts',
        'src/app.ts',
        'src/config/env.ts',
        'src/database/db.ts',
        'src/database/schema.ts',
        'src/database/migrations/.gitkeep',
        'src/auth/auth.ts',
        'src/auth/schema.ts',
        'src/modules/.gitkeep',
        'test/app.test.ts',
      ]),
    )
    expect(d.nextSteps).toEqual([
      'cd default-app',
      'bun install',
      'cp .env.example .env   # then fill in the values',
      'bun run dev',
    ])
    const app = await read(join(root, 'default-app'), 'src/app.ts')
    expect(app).toContain('.use(drizzle(db))')
    expect(app).toContain('.use(betterAuth(auth))')
    expect(app).toContain('.use(pgBoss({ url: env.DATABASE_URL }))')
    expect(app).not.toContain('@if')
    const pkg = JSON.parse(await read(join(root, 'default-app'), 'package.json'))
    expect(Object.keys(pkg.dependencies)).toEqual([
      '@sinclair/typebox',
      '@temenos/better-auth',
      '@temenos/drizzle',
      '@temenos/pg-boss',
      'better-auth',
      'drizzle-orm',
      'elysia',
      'temenos',
    ])
    expect(pkg.name).toBe('default-app')
  })

  it('--database none drops what needs a database, and its files', async () => {
    const r = await tmn(['new', 'no-db', '--database', 'none', '--no-git', '--json'])
    const d = data(r)
    expect(d.answers).toMatchObject({ database: 'none', auth: 'none', queue: 'none' })
    expect(
      d.files.some((f: string) => f.startsWith('src/database') || f.startsWith('src/auth')),
    ).toBe(false)
    const app = await read(join(root, 'no-db'), 'src/app.ts')
    expect(app).not.toContain('drizzle')
    expect(await read(join(root, 'no-db'), '.env.example')).not.toContain('DATABASE_URL')
  })

  it('every choice is a flag: jwt, bullmq, redis, resend, zod, no docs', async () => {
    const r = await tmn([
      'new',
      'everything',
      '--database',
      'postgres',
      '--auth',
      'jwt',
      '--queue',
      'bullmq',
      '--cache',
      'redis',
      '--mail',
      'resend',
      '--validation',
      'zod',
      '--no-docs',
      '--no-git',
      '--json',
    ])
    const dir = join(root, 'everything')
    const app = await read(dir, 'src/app.ts')
    for (const line of [
      '.use(jwt({ secret: env.JWT_SECRET }))',
      '.use(bullmq())',
      '.use(redis({ optional: true }))',
      '.use(resend({ from: env.MAIL_FROM }))',
      'docs: { enabled: false }',
    ])
      expect(app).toContain(line)
    expect(await read(dir, 'temenos.config.ts')).toContain("validation: 'zod'")
    expect(data(r).files).toContain('src/auth/user.ts')
    const env = await read(dir, '.env.example')
    expect(env.match(/REDIS_URL/g)).toHaveLength(1)
    expect(env).toContain('RESEND_API_KEY')
    expect(JSON.parse(await read(dir, 'package.json')).dependencies.zod).toBe('^4')
  })

  it('refuses a choice that is not valid, or that needs a database that was turned off', async () => {
    const bad = await tmn(['new', 'x1', '--auth', 'oauth', '--json'])
    expect(bad.code).toBe(2)
    expect(JSON.parse(bad.out).error.message).toContain(
      '--auth must be one of better-auth, jwt, none',
    )
    const conflict = await tmn([
      'new',
      'x2',
      '--database',
      'none',
      '--auth',
      'better-auth',
      '--json',
    ])
    expect(conflict.code).toBe(2)
    expect(JSON.parse(conflict.out).error.message).toContain('needs a database')
    const docs = await tmn(['new', 'x3', '--docs', '--no-docs', '--json'])
    expect(docs.code).toBe(2)
    expect(existsSync(join(root, 'x1'))).toBe(false)
  })

  it.each([
    [[], /where/],
    [['Bad_Name'], /not a usable app name/],
    [['plugin'], /not available yet/],
  ])('refuses the folder %j', async (args, message) => {
    const r = await tmn(['new', ...args, '--json'])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.out).error.message).toMatch(message)
  })

  it('refuses a folder that already has files, and accepts an empty one', async () => {
    await mkdir(join(root, 'taken'), { recursive: true })
    await writeFile(join(root, 'taken/file.txt'), 'x')
    const r = await tmn(['new', 'taken', '--no-git', '--json'])
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out).error.code).toBe('DIRECTORY_NOT_EMPTY')
    expect(await read(root, 'taken/file.txt')).toBe('x')
    await mkdir(join(root, 'empty-dir'))
    expect((await tmn(['new', 'empty-dir', '--no-git', '--json'])).code).toBe(0)
  })

  it('takes a path: the app is named after the last part, and the next steps are relative', async () => {
    const r = await tmn(['new', 'apps/nested-api', '--no-git', '--json'])
    expect(data(r).name).toBe('nested-api')
    expect(data(r).nextSteps[0]).toBe('cd apps/nested-api')
    expect(existsSync(join(root, 'apps/nested-api/package.json'))).toBe(true)
  })

  it('asks every question on a terminal, in order, and builds what was answered', async () => {
    // database, auth, queue, cache, mail, validation, docs
    const r = await tmn(['new', 'asked', '--no-git'], {
      tty: true,
      input: ['1', 'jwt', '2', '1', '1', '2', 'n'],
    })
    expect(r.code).toBe(0)
    expect(r.err).toContain('Database?')
    expect(r.err).toContain('Serve the API reference')
    expect(r.out).toContain('Created asked in asked (')
    expect(r.out).toContain('Next:')
    const app = await read(join(root, 'asked'), 'src/app.ts')
    expect(app).toContain('jwt(')
    expect(app).toContain('bullmq()')
    expect(app).toContain('redis(')
    expect(app).toContain('docs: { enabled: false }')
    expect(await read(join(root, 'asked'), 'temenos.config.ts')).toContain("'zod'")
  })

  it('does not offer a choice that needs a database once there is none', async () => {
    const r = await tmn(['new', 'asked-none', '--no-git', '--database', 'none'], {
      tty: true,
      input: ['', '', '', '', '', ''],
    })
    expect(r.code).toBe(0)
    const prompt = r.err.slice(r.err.indexOf('Authentication?'))
    expect(prompt.slice(0, prompt.indexOf('Background jobs?'))).not.toContain('better-auth')
    expect(prompt).not.toContain('pg-boss')
  })

  it('--yes takes the defaults without asking, even on a terminal', async () => {
    const r = await tmn(['new', 'yes-app', '--no-git', '--yes'], { tty: true })
    expect(r.err).toBe('')
    expect(r.out).toContain('Created yes-app')
  })

  it('git init by default (not inside another repository)', async () => {
    const r = await tmn(['new', 'with-git', '--json'])
    expect(data(r).git).toBe(true)
    expect(existsSync(join(root, 'with-git/.git'))).toBe(true)
    expect((await tmn(['new', 'no-git', '--no-git', '--json'])).out).toContain('"git":false')
  })
})

// ---- the generated apps themselves: type-check them and run their own test -------------------------------

const PATHS = {
  temenos: 'packages/temenos/src/index.ts',
  'temenos/cli': 'packages/temenos/src/cli/index.ts',
  'temenos/testing': 'packages/temenos/src/testing/index.ts',
  'temenos/schemas': 'packages/temenos/src/schemas/index.ts',
  '@temenos/drizzle': 'plugins/drizzle/src/index.ts',
  '@temenos/better-auth': 'plugins/better-auth/src/index.ts',
  '@temenos/jwt': 'plugins/jwt/src/index.ts',
  '@temenos/pg-boss': 'plugins/pg-boss/src/index.ts',
  '@temenos/bullmq': 'plugins/bullmq/src/index.ts',
  '@temenos/redis': 'plugins/redis/src/index.ts',
  '@temenos/resend': 'plugins/resend/src/index.ts',
}

/** The generated app, pointed at this repository's sources instead of the npm packages (not published yet). */
async function scaffold(name: string, flags: string[]) {
  await mkdir(GENERATED, { recursive: true })
  const r = await tmn(['new', name, '--no-git', '--json', ...flags], { cwd: GENERATED })
  expect(r.code).toBe(0)
  const dir = join(GENERATED, name)
  const config = JSON.parse(await read(dir, 'tsconfig.json'))
  config.compilerOptions.paths = Object.fromEntries(
    Object.entries(PATHS).map(([k, v]) => [k, [join(REPO, v)]]),
  )
  await writeFile(join(dir, 'tsconfig.json'), JSON.stringify(config, null, 2))
  return dir
}

async function exec(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(cmd, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, text: `${out}\n${err}` }
}

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:54329/temenos_test'
const reachable = await new SQL(DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)

const APPS = [
  { name: 'gen-default', flags: [], needsDatabase: true },
  { name: 'gen-none', flags: ['--database', 'none'], needsDatabase: false },
  {
    name: 'gen-everything',
    flags: [
      '--auth',
      'jwt',
      '--queue',
      'bullmq',
      '--cache',
      'redis',
      '--mail',
      'resend',
      '--validation',
      'zod',
      '--no-docs',
    ],
    needsDatabase: true,
  },
]

describe.each(APPS)('the generated app $name', ({ name, flags, needsDatabase }) => {
  it('type-checks', async () => {
    const dir = await scaffold(name, flags)
    const result = await exec(
      ['bun', '--bun', join(REPO, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'],
      dir,
    )
    expect(result.text.trim()).toBe('')
    expect(result.code).toBe(0)
  }, 60_000)

  it.skipIf(needsDatabase && !reachable)(
    'passes its own test',
    async () => {
      const dir = await scaffold(`${name}-run`, flags)
      const result = await exec(['bun', 'test'], dir, {
        DATABASE_URL,
        REDIS_URL: 'redis://localhost:6379',
      })
      expect(result.text).toContain('1 pass')
      expect(result.code).toBe(0)
    },
    60_000,
  )
})

describe('the Better Auth tables in a generated app', () => {
  it('have every field Better Auth itself declares, under the same names', async () => {
    const dir = await scaffold('gen-tables', [])
    const schema = (await import(join(dir, 'src/auth/schema.ts'))) as Record<
      string,
      Parameters<typeof getTableColumns>[0]
    >
    const tables = getAuthTables(
      betterAuth({
        emailAndPassword: { enabled: true },
        secret: 'x'.repeat(40),
        baseURL: 'http://localhost',
      }).options,
    )
    expect(Object.keys(schema).sort()).toEqual(Object.keys(tables).sort())
    for (const [key, table] of Object.entries(tables)) {
      const columns = Object.keys(getTableColumns(schema[key] as never)).sort()
      expect(columns).toEqual(['id', ...Object.keys(table.fields)].sort())
    }
  })
})
