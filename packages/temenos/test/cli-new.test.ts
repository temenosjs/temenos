import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { betterAuth } from 'better-auth'
import { getAuthTables } from 'better-auth/db'
import { getTableColumns } from 'drizzle-orm'
import { createPrompter } from '../src/cli/prompts'
import { renderTemplate } from '../src/cli/templates'
import {
  DATABASE_URL,
  databaseReachable,
  exec,
  GENERATED,
  read,
  scaffold,
  tmn,
  typecheck,
} from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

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

const run = (argv: string[], options: { tty?: boolean; input?: string[]; cwd?: string } = {}) =>
  tmn(argv, { ...options, cwd: options.cwd ?? root })
const data = (r: { out: string }) => JSON.parse(r.out).data as Json

describe('tmn new', () => {
  it('with no flags and no terminal creates the default app: Postgres, Better Auth, pg-boss, typebox, docs', async () => {
    const r = await run(['new', 'default-app', '--no-git', '--json'])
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
        '.dockerignore',
        '.env.example',
        '.gitignore',
        'Dockerfile',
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
      'docker run -d --name default-app-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=default_app postgres:17   # or set DATABASE_URL to your own',
      'bun run tmn db generate && bun run tmn db migrate   # the login tables',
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
      '@temenosjs/better-auth',
      '@temenosjs/drizzle',
      '@temenosjs/pg-boss',
      'better-auth',
      'drizzle-orm',
      'elysia',
      'temenos',
    ])
    expect(pkg.name).toBe('default-app')
  })

  it('--database none drops what needs a database, and its files', async () => {
    const r = await run(['new', 'no-db', '--database', 'none', '--no-git', '--json'])
    const d = data(r)
    expect(d.answers).toMatchObject({ database: 'none', auth: 'none', queue: 'none' })
    expect(
      d.files.some((f: string) => f.startsWith('src/database') || f.startsWith('src/auth')),
    ).toBe(false)
    const app = await read(join(root, 'no-db'), 'src/app.ts')
    expect(app).not.toContain('drizzle')
    expect(await read(join(root, 'no-db'), '.env.example')).not.toContain('DATABASE_URL')
  })

  it('oauth, memcached and smtp are flags too, wired by the same code as tmn add', async () => {
    const r = await run([
      'new',
      'more-choices',
      '--database',
      'none',
      '--auth',
      'oauth',
      '--queue',
      'none',
      '--cache',
      'memcached',
      '--mail',
      'smtp',
      '--no-git',
      '--json',
    ])
    expect(r.code).toBe(0)
    expect(data(r).answers).toMatchObject({ auth: 'oauth', cache: 'memcached', mail: 'smtp' })
    const dir = join(root, 'more-choices')
    const app = await read(dir, 'src/app.ts')
    for (const line of ['.use(oauth(', '.use(memcached())', '.use(smtp('])
      expect(app).toContain(line)
    const deps = JSON.parse(await read(dir, 'package.json')).dependencies
    for (const name of ['@temenosjs/oauth', '@temenosjs/memcached', '@temenosjs/smtp'])
      expect(deps[name]).toBeDefined()
    expect(await read(dir, 'AGENTS.md')).toContain('auth oauth')
  }, 60_000)

  it('api-keys needs a database: it writes the table and wires findApiKey', async () => {
    const refused = await run([
      'new',
      'keys-none',
      '--database',
      'none',
      '--auth',
      'api-keys',
      '--json',
    ])
    expect(refused.code).toBe(2)
    const r = await run([
      'new',
      'keys-app',
      '--auth',
      'api-keys',
      '--queue',
      'none',
      '--no-git',
      '--json',
    ])
    expect(r.code).toBe(0)
    const dir = join(root, 'keys-app')
    expect(await read(dir, 'src/app.ts')).toContain('.use(apiKeys({ find: findApiKey }))')
    expect(existsSync(join(dir, 'src/auth/api-keys.schema.ts'))).toBe(true)
  }, 60_000)

  it('every choice is a flag: jwt, bullmq, redis, resend, zod, no docs', async () => {
    const r = await run([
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
    const bad = await run(['new', 'x1', '--auth', 'saml', '--json'])
    expect(bad.code).toBe(2)
    expect(JSON.parse(bad.out).error.message).toContain(
      '--auth must be one of better-auth, jwt, oauth, api-keys, none',
    )
    const conflict = await run([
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
    const docs = await run(['new', 'x3', '--docs', '--no-docs', '--json'])
    expect(docs.code).toBe(2)
    expect(existsSync(join(root, 'x1'))).toBe(false)
  })

  it.each([
    [[], /where/],
    [['Bad_Name'], /not a usable app name/],
    [['plugin'], /name the plugin/],
  ])('refuses the folder %j', async (args, message) => {
    const r = await run(['new', ...args, '--json'])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.out).error.message).toMatch(message)
  })

  it('refuses a folder that already has files, and accepts an empty one', async () => {
    await mkdir(join(root, 'taken'), { recursive: true })
    await writeFile(join(root, 'taken/file.txt'), 'x')
    const r = await run(['new', 'taken', '--no-git', '--json'])
    expect(r.code).toBe(1)
    expect(JSON.parse(r.out).error.code).toBe('DIRECTORY_NOT_EMPTY')
    expect(await read(root, 'taken/file.txt')).toBe('x')
    await mkdir(join(root, 'empty-dir'))
    expect((await run(['new', 'empty-dir', '--no-git', '--json'])).code).toBe(0)
  })

  it('the next steps ask for nothing when the app needs nothing', async () => {
    const r = await run([
      'new',
      'plain-api',
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
      '--yes',
      '--no-git',
      '--json',
    ])
    expect(data(r).nextSteps).toEqual([
      'cd plain-api',
      'bun install',
      'cp .env.example .env',
      'bun run dev',
    ])
    expect(await read(join(root, 'plain-api'), 'README.md')).not.toContain('docker run -d')
  })

  it('takes a path: the app is named after the last part, and the next steps are relative', async () => {
    const r = await run(['new', 'apps/nested-api', '--no-git', '--json'])
    expect(data(r).name).toBe('nested-api')
    expect(data(r).nextSteps[0]).toBe('cd apps/nested-api')
    expect(existsSync(join(root, 'apps/nested-api/package.json'))).toBe(true)
  })

  it('asks every question on a terminal, in order, and builds what was answered', async () => {
    // database, auth, queue, cache, mail, validation, docs
    const r = await run(['new', 'asked', '--no-git'], {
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
    const r = await run(['new', 'asked-none', '--no-git', '--database', 'none'], {
      tty: true,
      input: ['', '', '', '', '', ''],
    })
    expect(r.code).toBe(0)
    const prompt = r.err.slice(r.err.indexOf('Authentication?'))
    expect(prompt.slice(0, prompt.indexOf('Background jobs?'))).not.toContain('better-auth')
    expect(prompt).not.toContain('pg-boss')
  })

  it('--yes takes the defaults without asking, even on a terminal', async () => {
    const r = await run(['new', 'yes-app', '--no-git', '--yes'], { tty: true })
    expect(r.err).toBe('')
    expect(r.out).toContain('Created yes-app')
  })

  it('git init by default (not inside another repository)', async () => {
    const r = await run(['new', 'with-git', '--json'])
    expect(data(r).git).toBe(true)
    expect(existsSync(join(root, 'with-git/.git'))).toBe(true)
    expect((await run(['new', 'no-git', '--no-git', '--json'])).out).toContain('"git":false')
  })
})

// ---- the generated apps themselves: type-check them and run their own test -------------------------------

describe('the Dockerfile of a new app', () => {
  // `bun run docker:smoke` builds and runs it for real; these check what each choice writes
  const dockerfile = async (name: string, flags: string[]) => {
    const r = await run(['new', name, ...flags, '--no-git', '--no-ai', '--json'])
    expect(r.code).toBe(0)
    expect(data(r).files).toEqual(expect.arrayContaining(['Dockerfile', '.dockerignore']))
    return {
      file: await read(join(root, name), 'Dockerfile'),
      ignore: await read(join(root, name), '.dockerignore'),
    }
  }

  it('builds the bundle, runs it as the bun user with a health check, and names the app', async () => {
    const { file, ignore } = await dockerfile('docker-default', [])
    expect(file).not.toContain('@if')
    expect(file).toContain('docker build -t docker-default .')
    // a private registry's .npmrc comes as a build secret, never as a file of a layer
    expect(file).toContain(
      'RUN --mount=type=secret,id=npmrc,target=/root/.npmrc bun install --frozen-lockfile --production',
    )
    expect(file).toContain('RUN bun run tmn build')
    expect(file).toContain('ENV NODE_ENV=production')
    expect(file).toContain('USER bun')
    expect(file).toContain('HEALTHCHECK')
    expect(file).toContain("'/health'")
    // `tmn build` writes dist/<entry name>.js; the template's entry is src/main.ts
    expect(file).toContain('CMD ["bun", "dist/main.js"]')
    expect(await read(join(root, 'docker-default'), 'src/main.ts')).toContain('listen')
    expect(file).toContain('bun run tmn db migrate')
    expect(file).not.toContain('VOLUME')
    // secrets and local builds stay out of the image, at any depth
    for (const line of ['node_modules', 'dist', '.env', '.env.*', '.git', '.npmrc', '*.pem'])
      expect(ignore.split('\n')).toContain(`**/${line}`)
    expect(ignore.split('\n')).toContain('!**/.env.example')
    expect(ignore.split('\n')).toContain('infra')
    expect(ignore).not.toContain('@if')
  })

  it('with SQLite keeps the database file on a volume the app can write', async () => {
    const { file, ignore } = await dockerfile('docker-sqlite', [
      '--database',
      'sqlite',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    expect(file).toContain('RUN mkdir -p data && chown bun:bun data')
    expect(file).toContain('VOLUME /app/data')
    expect(file).toContain('DATABASE_URL=file:/app/data/docker_sqlite.db')
    expect(file.indexOf('chown bun:bun data')).toBeLessThan(file.indexOf('USER bun'))
    expect(ignore).toContain('*.db')
  })

  it('with no database has no migrate step', async () => {
    const { file, ignore } = await dockerfile('docker-no-db', ['--database', 'none'])
    expect(file).not.toContain('db migrate')
    expect(file).not.toContain('VOLUME')
    // database files are left out of every image, whatever the app uses
    expect(ignore).toContain('**/*.db')
  })
})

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
    const result = await typecheck(dir)
    expect(result.text.trim()).toBe('')
    expect(result.code).toBe(0)
  }, 60_000)

  it.skipIf(needsDatabase && !databaseReachable)(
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

describe('a new app with each mail provider', () => {
  it.each(['sendgrid', 'ses', 'postmark', 'mailgun', 'brevo', 'smtp'])(
    '%s: wired in, type-checks and passes its own test',
    async (mail) => {
      const none = ['--database', 'none', '--auth', 'none', '--queue', 'none']
      const dir = await scaffold(`gen-mail-${mail}`, [...none, '--mail', mail])
      expect(await read(dir, 'src/app.ts')).toContain(`.use(${mail}({ from: env.MAIL_FROM }))`)
      expect(JSON.parse(await read(dir, 'package.json')).dependencies).toHaveProperty([
        `@temenosjs/${mail}`,
      ])
      expect(await read(dir, 'AGENTS.md')).toContain(`mail ${mail}`)
      const [types, tests] = await Promise.all([typecheck(dir), exec(['bun', 'test'], dir, {})])
      expect(types.text.trim()).toBe('')
      expect(tests.text).toContain('1 pass')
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
        // as the template's auth.ts declares it
        user: {
          additionalFields: { role: { type: 'string', defaultValue: 'member', input: false } },
        },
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

describe('what an app needs to run its own tests', () => {
  it('lists @elysiajs/eden, which temenos/testing needs and temenos only suggests', async () => {
    const dir = await scaffold('new-eden', ['--yes'])
    const pkg = JSON.parse(await read(dir, 'package.json'))
    expect(pkg.devDependencies['@elysiajs/eden']).toMatch(/^\^1\./)
    expect(pkg.dependencies['@elysiajs/eden']).toBeUndefined()
  })
})
