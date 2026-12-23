import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PLUGINS } from '../src/cli/plugins'
import { PACKAGE_RANGE } from '../src/cli/range'
import { GENERATED, read, scaffold, tmn, typecheck } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

/** A new app with no database, auth or queue, linked to this repository's sources. */
const bare = (flags: string[] = []) =>
  scaffold(`add-${++counter}`, [
    '--database',
    'none',
    '--auth',
    'none',
    '--queue',
    'none',
    ...flags,
  ])

const run = (dir: string, ...args: string[]) => tmn([...args, '--json'], { cwd: dir })
const add = (dir: string, name: string, ...flags: string[]) =>
  run(dir, 'add', name, '--yes', '--no-install', ...flags)
const out = (r: { out: string }) => JSON.parse(r.out) as Json
const data = (r: { out: string }) => out(r).data as Json
const code = (r: { out: string }) => out(r).error?.code as string

const FILES = ['package.json', 'src/app.ts', 'src/config/env.ts', '.env.example']
const snapshot = async (dir: string) =>
  Object.fromEntries(await Promise.all(FILES.map(async (f) => [f, await read(dir, f)])))

describe('tmn add: the preview', () => {
  it('without --yes and without a terminal it shows the change and applies nothing', async () => {
    const dir = await bare()
    const before = await snapshot(dir)
    const r = await run(dir, 'add', 'resend', '--no-install')
    expect(r.code).toBe(0)
    const d = data(r)
    expect(d).toMatchObject({
      action: 'add',
      plugin: 'resend',
      package: '@temenosjs/resend',
      provides: 'Mail',
      applied: false,
    })
    expect(d.changes.map((c: Json) => c.file)).toEqual([
      'package.json',
      'src/app.ts',
      'src/config/env.ts',
      '.env.example',
    ])
    expect(await snapshot(dir)).toEqual(before)
  })

  it('shows what it adds, in text, before asking', async () => {
    const dir = await bare()
    const r = await tmn(['add', 'resend', '--no-install'], { cwd: dir })
    expect(r.out).toContain('Adding resend (@temenosjs/resend)')
    expect(r.out).toContain('provides   Mail')
    expect(r.out).toContain('env        MAIL_FROM, RESEND_API_KEY')
    expect(r.out).toContain('Nothing was changed. Run it again with --yes')
  })

  it('asks on a terminal: yes applies, no does not', async () => {
    const no = await bare()
    const declined = await tmn(['add', 'redis', '--no-install'], {
      cwd: no,
      tty: true,
      input: ['n'],
    })
    expect(declined.out).toContain('Nothing was changed')
    expect(await read(no, 'package.json')).not.toContain('@temenosjs/redis')
    const yes = await bare()
    await tmn(['add', 'redis', '--no-install'], { cwd: yes, tty: true, input: ['y'] })
    expect(await read(yes, 'package.json')).toContain('@temenosjs/redis')
  })

  it('lists the routes and tables a plugin brings', async () => {
    const dir = await bare()
    await add(dir, 'drizzle')
    const r = await tmn(['add', 'better-auth', '--no-install'], { cwd: dir })
    expect(r.out).toContain('routes     /api/auth/*')
    expect(r.out).toContain('tables     user, session, account, verification')
  })
})

describe('tmn add', () => {
  it('wires a plugin in: package, app.ts, env.ts and .env.example', async () => {
    const dir = await bare()
    const r = await add(dir, 'resend')
    expect(data(r)).toMatchObject({ applied: true, installed: false })
    expect(JSON.parse(await read(dir, 'package.json')).dependencies['@temenosjs/resend']).toBe(
      PACKAGE_RANGE,
    )
    const app = await read(dir, 'src/app.ts')
    expect(app).toContain("import { resend } from '@temenosjs/resend'")
    expect(app).toContain('  .use(resend({ from: env.MAIL_FROM }))')
    expect(await read(dir, 'src/config/env.ts')).toContain('  MAIL_FROM: t.String(),')
    const example = await read(dir, '.env.example')
    expect(example).toContain('RESEND_API_KEY=')
    expect(example).toContain('MAIL_FROM=')
  })

  it('puts plugins before the modules, and sentry first', async () => {
    const dir = await bare()
    await tmn(['gen', 'module', 'loans', '--json'], { cwd: dir })
    await add(dir, 'resend')
    await add(dir, 'redis')
    await add(dir, 'sentry')
    const app = await read(dir, 'src/app.ts')
    const at = (text: string) => app.indexOf(text)
    expect(at('.use(sentry())')).toBeLessThan(at('.use(resend('))
    expect(at('.use(resend(')).toBeLessThan(at('.use(redis('))
    expect(at('.use(redis(')).toBeLessThan(at('.use(loansRoutes)'))
  })

  it('does not repeat env lines two plugins share', async () => {
    const dir = await bare()
    await add(dir, 'bullmq')
    await add(dir, 'redis').catch(() => undefined)
    expect((await read(dir, '.env.example')).match(/REDIS_URL=/g)).toHaveLength(1)
  })

  it.each([
    ['an unknown plugin', ['nope'], 'UNKNOWN_PLUGIN'],
    ['no plugin name', [], 'USAGE'],
  ])('refuses %s', async (_name, args, expected) => {
    const dir = await bare()
    expect(code(await run(dir, 'add', ...args, '--yes'))).toBe(expected)
  })

  it('refuses a plugin that needs another, one that is already there, and a second provider of a contract', async () => {
    const dir = await bare()
    const needs = await add(dir, 'pg-boss')
    expect(code(needs)).toBe('NEEDS_PLUGIN')
    expect(out(needs).error.message).toContain("run 'tmn add drizzle' first")
    await add(dir, 'bullmq')
    expect(code(await add(dir, 'bullmq'))).toBe('ALREADY_ADDED')
    const conflict = await add(dir, 'drizzle').then(() => add(dir, 'pg-boss'))
    expect(code(conflict)).toBe('CONFLICT')
    expect(out(conflict).error.message).toContain('tmn remove bullmq')
  })

  it('adds a second way to sign in: Auth providers join each other (ADR-131)', async () => {
    const dir = await bare()
    expect((await add(dir, 'jwt')).code).toBe(0)
    const second = await add(dir, 'oauth')
    expect(second.code).toBe(0)
    expect(code(second)).toBeUndefined()
    const app = await read(dir, 'src/app.ts')
    expect(app).toContain('jwt(')
    expect(app).toContain('oauth(')
  })

  it('writes nothing when a step is refused', async () => {
    const dir = await bare()
    await writeFile(join(dir, 'src/app.ts'), 'export const app = (await import("x")).default\n')
    const before = await snapshot(dir)
    expect(code(await add(dir, 'resend'))).toBe('CANNOT_EDIT')
    expect(await snapshot(dir)).toEqual(before)
  })

  it('refuses outside a project', async () => {
    expect(code(await tmn(['add', 'redis', '--yes', '--json'], { cwd: GENERATED }))).toBe(
      'NO_PROJECT',
    )
  })

  it('adds a database: its files, DATABASE_URL, and the plugin', async () => {
    const dir = await bare()
    const r = await add(dir, 'drizzle')
    expect(data(r).changes.map((c: Json) => c.file)).toEqual(
      expect.arrayContaining([
        'package.json',
        'src/app.ts',
        'src/config/env.ts',
        '.env.example',
        'src/database/db.ts',
        'src/database/schema.ts',
      ]),
    )
    expect(await read(dir, 'src/app.ts')).toContain('.use(drizzle(db))')
    expect(await read(dir, 'src/app.ts')).toContain("import { db } from './database/db'")
    expect(await read(dir, '.env.example')).toContain(
      `DATABASE_URL=postgres://postgres:postgres@localhost:5432/add_${counter}`,
    )
    expect(existsSync(join(dir, 'src/database/db.ts'))).toBe(true)
  })

  it('leaves a file that is already there as it is', async () => {
    const dir = await bare()
    await writeFile(join(dir, 'src/database.placeholder'), '')
    await add(dir, 'drizzle')
    await writeFile(join(dir, 'src/database/db.ts'), '// mine\n')
    await run(dir, 'remove', 'drizzle', '--yes', '--no-install')
    const again = await add(dir, 'drizzle')
    expect(data(again).notes.join(' ')).toContain('src/database/db.ts already exists')
    expect(await read(dir, 'src/database/db.ts')).toBe('// mine\n')
  })
})

describe('tmn remove', () => {
  // the databases write the database client, which remove keeps (it may be edited) with what it imports
  const removable = PLUGINS.filter(
    (p) =>
      !p.needs &&
      p.name !== 'drizzle' &&
      p.name !== 'prisma' &&
      p.name !== 'kysely' &&
      p.name !== 'mongodb' &&
      p.name !== 'mongoose' &&
      p.name !== 'typeorm',
  ).map((p) => p.name)

  it.each(removable)(
    '%s: add then remove gives back the same package.json, app.ts, env.ts and .env.example',
    async (name) => {
      const dir = await bare()
      const before = await snapshot(dir)
      expect((await add(dir, name)).code).toBe(0)
      expect(await snapshot(dir)).not.toEqual(before)
      const removed = await run(dir, 'remove', name, '--yes', '--no-install')
      expect(removed.code).toBe(0)
      expect(await snapshot(dir)).toEqual(before)
    },
  )

  it('keeps what another plugin still needs (DATABASE_URL, the env import)', async () => {
    const dir = await bare()
    await add(dir, 'drizzle')
    await add(dir, 'pg-boss')
    await add(dir, 'resend')
    await run(dir, 'remove', 'resend', '--yes', '--no-install')
    await run(dir, 'remove', 'pg-boss', '--yes', '--no-install')
    expect(await read(dir, 'src/config/env.ts')).toContain('DATABASE_URL')
    expect(await read(dir, 'src/app.ts')).toContain('.use(drizzle(db))')
    expect(await read(dir, '.env.example')).toContain('DATABASE_URL=')
    expect(await read(dir, 'src/app.ts')).not.toContain('pgBoss')
  })

  it('refuses while another plugin needs it, while other code imports it, and when it was never added', async () => {
    const dir = await bare()
    await add(dir, 'drizzle')
    await add(dir, 'pg-boss')
    const needed = await run(dir, 'remove', 'drizzle', '--yes')
    expect(code(needed)).toBe('IN_USE')
    expect(out(needed).error.message).toContain('pg-boss needs drizzle')
    await add(dir, 'redis')
    await writeFile(
      join(dir, 'src/cache-use.ts'),
      "import { redis } from '@temenosjs/redis'\nexport const x = redis\n",
    )
    const imported = await run(dir, 'remove', 'redis', '--yes', '--no-install')
    expect(code(imported)).toBe('IN_USE')
    expect(out(imported).error.message).toContain('src/cache-use.ts')
    expect(await read(dir, 'src/app.ts')).toContain('redis(')
    expect((await run(dir, 'remove', 'redis', '--yes', '--no-install', '--force')).code).toBe(0)
    expect(code(await run(dir, 'remove', 'sentry', '--yes'))).toBe('NOT_ADDED')
  })

  it('shows the preview first, too', async () => {
    const dir = await bare()
    await add(dir, 'redis')
    const r = await run(dir, 'remove', 'redis', '--no-install')
    expect(data(r)).toMatchObject({ action: 'remove', applied: false })
    expect(await read(dir, 'src/app.ts')).toContain('redis(')
  })

  it('says which files it kept', async () => {
    const dir = await bare()
    await add(dir, 'jwt')
    const r = await run(dir, 'remove', 'jwt', '--yes', '--no-install')
    expect(data(r).notes.join(' ')).toContain('Kept src/auth/user.ts')
  })
})

describe('an app grown with tmn add compiles', () => {
  it('database, Better Auth, pg-boss, Redis, Resend, S3, MSG91 and Sentry together', async () => {
    const dir = await bare()
    for (const name of [
      'sentry',
      'drizzle',
      'better-auth',
      'pg-boss',
      'redis',
      'resend',
      's3',
      'msg91',
    ])
      expect(code(await add(dir, name)), name).toBeUndefined()
    await tmn(['gen', 'module', 'loans', '--json'], { cwd: dir })
    const app = await read(dir, 'src/app.ts')
    expect(app.indexOf('.use(sentry())')).toBeLessThan(app.indexOf('.use(drizzle(db))'))
    expect(app.indexOf('.use(msg91())')).toBeLessThan(app.indexOf('.use(loansRoutes)'))
    const checked = await typecheck(dir)
    expect(checked.text.trim()).toBe('')
  }, 90_000)

  it('OAuth on its own', async () => {
    const dir = await bare()
    const r = await add(dir, 'oauth')
    expect(code(r)).toBeUndefined()
    const app = await read(dir, 'src/app.ts')
    expect(app).toMatch(/import \{ oauth, github, google \} from '@temenosjs\/oauth'/)
    expect(await read(dir, 'src/config/env.ts')).toContain('SESSION_SECRET')
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 60_000)

  it.each(['postgres', 'mysql', 'sqlite'])(
    'API keys on %s: the table, the helpers and the wiring compile',
    async (dialect) => {
      const dir = await bare()
      expect(
        code(await add(dir, 'drizzle', ...(dialect === 'postgres' ? [] : ['--database', dialect]))),
      ).toBeUndefined()
      expect(code(await add(dir, 'api-keys'))).toBeUndefined()
      const schema = await read(dir, 'src/auth/api-keys.schema.ts')
      expect(schema).toContain(
        { postgres: 'pg-core', mysql: 'mysql-core', sqlite: 'sqlite-core' }[dialect] as string,
      )
      expect(await read(dir, 'src/database/schema.ts')).toContain(
        "export * from '../auth/api-keys.schema'",
      )
      expect(await read(dir, 'src/app.ts')).toContain('.use(apiKeys({ find: findApiKey }))')
      // the scaffold has no mysql2 driver installed, so a MySQL app is not type-checked here
      if (dialect !== 'mysql') expect((await typecheck(dir)).text.trim()).toBe('')
    },
    90_000,
  )

  it('OpenTelemetry on its own, first in the chain', async () => {
    const dir = await bare()
    expect(code(await add(dir, 'opentelemetry'))).toBeUndefined()
    const app = await read(dir, 'src/app.ts')
    expect(app).toContain('.use(opentelemetry())')
    expect(await read(dir, '.env.example')).toContain('OTEL_EXPORTER_OTLP_ENDPOINT')
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 60_000)

  it('server timing: before the modules, alongside OpenTelemetry', async () => {
    const dir = await bare()
    expect(code(await add(dir, 'opentelemetry'))).toBeUndefined()
    expect(code(await add(dir, 'server-timing'))).toBeUndefined()
    const app = await read(dir, 'src/app.ts')
    expect(app).toContain("import { serverTiming } from '@temenosjs/server-timing'")
    expect(app).toContain('.use(serverTiming())')
    expect(app.indexOf('.use(opentelemetry())')).toBeLessThan(app.indexOf('.use(serverTiming())'))
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 60_000)

  it('job dashboard: behind a password from the environment', async () => {
    const dir = await bare()
    expect(code(await add(dir, 'jobs-dashboard'))).toBeUndefined()
    expect(await read(dir, 'src/app.ts')).toContain(
      '.use(jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD }))',
    )
    expect(await read(dir, '.env.example')).toContain('JOBS_DASHBOARD_PASSWORD=local-only-password')
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 60_000)

  it.each(['postgres', 'sqlite'])(
    'webhooks on %s: tables, options file and what is left to do',
    async (dialect) => {
      const dir = await bare()
      await add(dir, 'drizzle', ...(dialect === 'postgres' ? [] : ['--database', dialect]))
      const added = await add(dir, 'webhooks')
      expect(code(added)).toBeUndefined()
      expect(JSON.stringify(added)).toContain('Set ENCRYPTION_KEY')
      expect(await read(dir, 'src/app.ts')).toContain('.use(webhooks(webhookOptions))')
      expect(await read(dir, 'src/webhooks/webhooks.schema.ts')).toContain(
        dialect === 'postgres'
          ? "'@temenosjs/webhooks/drizzle'"
          : "'@temenosjs/webhooks/drizzle/sqlite'",
      )
      expect(await read(dir, 'src/database/schema.ts')).toContain(
        "export * from '../webhooks/webhooks.schema'",
      )
      expect(await read(dir, '.env.example')).toContain('ENCRYPTION_KEY=')
      expect((await typecheck(dir)).text.trim()).toBe('')
    },
    90_000,
  )

  it.each([
    ['web-push', '.use(webPush({ subject: env.PUSH_SUBJECT }))', 'VAPID_PUBLIC_KEY', 'fcm'],
    ['fcm', '.use(fcm())', 'FCM_CREDENTIALS', 'web-push'],
  ])(
    '%s: wired in, one Push provider only',
    async (name, use, variable, other) => {
      const dir = await bare()
      expect(code(await add(dir, name))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).toContain(use)
      expect(await read(dir, '.env.example')).toContain(variable)
      expect((await typecheck(dir)).text.trim()).toBe('')
      expect(code(await add(dir, other))).toBeTruthy()
    },
    60_000,
  )

  it.each([
    ['sendgrid', 'SENDGRID_API_KEY='],
    ['ses', 'AWS_REGION=ap-south-1'],
    ['postmark', 'POSTMARK_SERVER_TOKEN='],
    ['mailgun', 'MAILGUN_DOMAIN=mg.example.com'],
    ['brevo', 'BREVO_API_KEY='],
  ])(
    '%s: wired in, one Mail provider only',
    async (name, line) => {
      const dir = await bare()
      expect(code(await add(dir, name))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).toContain(`.use(${name}({ from: env.MAIL_FROM }))`)
      expect(await read(dir, '.env.example')).toContain(line)
      expect((await typecheck(dir)).text.trim()).toBe('')
      expect(code(await add(dir, 'resend'))).toBe('CONFLICT')
    },
    60_000,
  )

  it.each([
    ['posthog', 'POSTHOG_PROJECT_TOKEN='],
    ['launchdarkly', 'LAUNCHDARKLY_SDK_KEY='],
  ])(
    '%s: wired in, one Flags provider only',
    async (name, line) => {
      const dir = await bare()
      expect(code(await add(dir, name))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).toContain(`.use(${name}())`)
      // no key yet: flags still come from FLAG_<NAME>
      expect((await read(dir, '.env.example')).split('\n')).toContain(line)
      expect((await typecheck(dir)).text.trim()).toBe('')
      expect(code(await add(dir, name === 'posthog' ? 'launchdarkly' : 'posthog'))).toBeTruthy()
    },
    60_000,
  )

  it.each(['meilisearch', 'typesense'])(
    '%s: wired in, one Search provider only',
    async (name) => {
      const dir = await bare()
      expect(code(await add(dir, name))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).toContain(`.use(${name}())`)
      expect(await read(dir, '.env.example')).toContain(
        name === 'typesense' ? 'TYPESENSE_API_KEY' : 'MEILISEARCH_URL',
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      expect(code(await add(dir, name === 'typesense' ? 'meilisearch' : 'typesense'))).toBeTruthy()
    },
    60_000,
  )

  it.each(['stripe', 'razorpay'])(
    '%s: wired in; the other Payments provider joins it at its own webhook address',
    async (name) => {
      const dir = await bare()
      expect(code(await add(dir, name))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).toContain(`.use(${name}())`)
      expect(await read(dir, '.env.example')).toContain(
        name === 'stripe' ? 'STRIPE_WEBHOOK_SECRET' : 'RAZORPAY_KEY_SECRET',
      )
      expect((await typecheck(dir)).text.trim()).toBe('')
      const other = name === 'stripe' ? 'razorpay' : 'stripe'
      const result = await add(dir, other)
      expect(code(result)).toBeUndefined()
      expect(JSON.stringify(result)).toContain(`provider: '${other}'`)
      const app = await read(dir, 'src/app.ts')
      expect(app).toContain(`.use(${name}())`)
      expect(app).toContain(`.use(${other}({ prefix: '/payments/${other}' }))`)
      expect(await read(dir, '.env.example')).toContain(`POST /payments/${other}/webhook`)
      expect((await typecheck(dir)).text.trim()).toBe('')
      expect(code(await run(dir, 'remove', other, '--yes', '--no-install'))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).not.toContain(other)
      expect(await read(dir, '.env.example')).not.toContain(`/payments/${other}/webhook`)
    },
    60_000,
  )

  it.each([
    ['paypal', 'PAYPAL_WEBHOOK_ID'],
    ['paddle', 'PADDLE_CLIENT_TOKEN'],
    ['mollie', 'APP_URL'],
    ['cashfree', 'CASHFREE_ENVIRONMENT'],
    ['paystack', 'PAYSTACK_WEBHOOK_SECRET'],
  ])(
    '%s: wired in beside another Payments provider, and type-checks',
    async (name, variable) => {
      const dir = await bare()
      expect(code(await add(dir, 'stripe'))).toBeUndefined()
      expect(code(await add(dir, name))).toBeUndefined()
      expect(await read(dir, 'src/app.ts')).toContain(
        `.use(${name}({ prefix: '/payments/${name}' }))`,
      )
      expect(await read(dir, '.env.example')).toContain(variable)
      expect((await typecheck(dir)).text.trim()).toBe('')
    },
    60_000,
  )

  it('tmn new with api-keys, memcached and smtp type-checks like the same plugins added later', async () => {
    const dir = await scaffold(`add-${++counter}`, [
      '--database',
      'sqlite',
      '--auth',
      'api-keys',
      '--queue',
      'none',
      '--cache',
      'memcached',
      '--mail',
      'smtp',
    ])
    const app = await read(dir, 'src/app.ts')
    for (const line of ['.use(apiKeys({ find: findApiKey }))', '.use(memcached())', '.use(smtp('])
      expect(app).toContain(line)
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 90_000)

  it('JWT on its own', async () => {
    const dir = await bare()
    await add(dir, 'jwt')
    expect((await typecheck(dir)).text.trim()).toBe('')
  }, 60_000)
})
