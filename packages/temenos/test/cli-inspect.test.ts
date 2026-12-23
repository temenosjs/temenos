import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, read, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const bare = () =>
  scaffold(`inspect-${++counter}`, ['--database', 'none', '--auth', 'none', '--queue', 'none'])
const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const write = (dir: string, path: string, text: string) => writeFile(join(dir, path), text)

/** An app with `loans` (routes of every access kind) and `books`. */
async function library() {
  const dir = await bare()
  await run(dir, 'gen', 'module', 'books')
  await run(dir, 'gen', 'module', 'loans')
  await write(
    dir,
    'src/modules/loans/loans.routes.ts',
    `import { errors, routes, t } from 'temenos'
import { LoansItem } from './loans.schema'
import { loansService } from './loans.service'

// two codes for one status: the routes list shows both
const LoanError = errors({ NO_COPY_LEFT: [409, 'No copy left'], LIMIT_REACHED: [409, 'Limit reached'] })

export const loansRoutes = routes('/loans', { tag: 'Loans', errors: LoanError })
  .get('/', () => loansService.list(), { response: t.Array(LoansItem) })
  .get('/open', () => ({ ok: true }), { public: true })
  .get('/:id', ({ params }) => ({ id: params.id }), { params: t.Object({ id: t.String() }) })
  .post('/', () => ({ id: '1' }), { role: ['librarian', 'admin'], body: t.Object({ bookId: t.String() }) })
`,
  )
  return dir
}

describe('tmn routes', () => {
  it('lists every route with access, inputs and errors', async () => {
    const dir = await library()
    const r = await run(dir, 'routes')
    expect(r.ok).toBe(true)
    const byKey = Object.fromEntries(r.data.routes.map((x: Json) => [`${x.method} ${x.path}`, x]))
    expect(Object.keys(byKey)).toEqual(
      expect.arrayContaining([
        'GET /loans',
        'GET /loans/open',
        'GET /loans/:id',
        'POST /loans',
        'GET /books',
      ]),
    )
    expect(byKey['GET /loans']).toMatchObject({ access: 'login', tag: 'Loans', roles: [] })
    expect(byKey['GET /loans/open'].access).toBe('public')
    expect(byKey['POST /loans']).toMatchObject({ access: 'role', roles: ['librarian', 'admin'] })
    expect(byKey['POST /loans'].input).toEqual({ body: true, query: false, params: false })
    expect(byKey['POST /loans'].errors).toEqual(
      expect.arrayContaining([
        '400 VALIDATION_FAILED',
        '401 UNAUTHORIZED',
        '403 FORBIDDEN',
        '409 NO_COPY_LEFT|LIMIT_REACHED',
      ]),
    )
    expect(byKey['GET /loans/:id'].errors).toContain('404 NOT_FOUND')
    expect(byKey['GET /loans/open'].errors).not.toContain('401 UNAUTHORIZED')
  }, 60_000)

  it('hides /health and the API reference unless --all, and filters by tag', async () => {
    const dir = await library()
    const paths = (r: Json) => r.data.routes.map((x: Json) => x.path)
    expect(paths(await run(dir, 'routes'))).not.toContain('/health')
    expect(paths(await run(dir, 'routes', '--all'))).toContain('/health')
    const loans = await run(dir, 'routes', '--tag', 'loans')
    expect(paths(loans).every((p: string) => p.startsWith('/loans'))).toBe(true)
  }, 60_000)

  it('prints a table for people', async () => {
    const dir = await library()
    const r = await tmn(['routes'], { cwd: dir })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/METHOD\s+PATH\s+ACCESS/)
    expect(r.out).toMatch(/POST\s+\/loans\s+role librarian,admin\s+Loans\s+body/)
  }, 60_000)

  it('says when the app does not load', async () => {
    const dir = await bare()
    await write(dir, 'src/app.ts', `throw new Error('DATABASE_URL is required')\n`)
    const r = await run(dir, 'routes')
    expect(r.error.code).toBe('APP_FAILED')
    expect(r.error.message).toContain('DATABASE_URL is required')
  }, 60_000)

  it('says when the file does not export an app', async () => {
    const dir = await bare()
    await write(dir, 'src/app.ts', `export const nothing = 1\n`)
    expect((await run(dir, 'routes')).error.code).toBe('NO_APP')
  }, 60_000)

  it('fails outside a project', async () => {
    const r = JSON.parse((await tmn(['routes', '--json'], { cwd: GENERATED })).out)
    expect(r.error.code).toBe('NO_PROJECT')
  })
})

describe('tmn openapi', () => {
  it('writes openapi.json', async () => {
    const dir = await library()
    const r = await run(dir, 'openapi')
    expect(r.data).toMatchObject({ output: 'openapi.json' })
    const spec = JSON.parse(await read(dir, 'openapi.json'))
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/loans', '/loans/{id}', '/books']),
    )
    expect(spec.paths['/loans'].post.security).toBeDefined()
  }, 60_000)

  it('--out writes where asked', async () => {
    const dir = await library()
    const r = await run(dir, 'openapi', '--out', 'spec.json')
    expect(r.data.output).toBe('spec.json')
    expect(existsSync(join(dir, 'spec.json'))).toBe(true)
  }, 60_000)

  it('writes a large document in full (a 1 MB spec was cut off)', async () => {
    const dir = await library()
    await write(
      dir,
      'src/modules/books/books.routes.ts',
      `import { routes } from 'temenos'

// 300 routes with long descriptions: a document of about 1.6 MB
let built = routes('/books', { tag: 'Books', public: true })
for (let i = 0; i < 300; i++) {
  built = built.get(\`/shelf-\${i}\`, () => ({ ok: true }), {
    detail: { description: \`Shelf \${i}. \${'A long description of the shelf. '.repeat(160)}\` },
  }) as never
}
export const booksRoutes = built
`,
    )
    const r = await run(dir, 'openapi', '--out', 'big.json')
    expect(r.ok).toBe(true)
    const text = await read(dir, 'big.json')
    expect(text.length).toBeGreaterThan(1_000_000)
    const spec = JSON.parse(text)
    expect(spec.paths['/books/shelf-299'].get.description).toStartWith('Shelf 299.')
  }, 60_000)

  it('--check passes on a current file and fails, naming the routes, on a stale one', async () => {
    const dir = await library()
    expect((await run(dir, 'openapi', '--check')).error.code).toBe('OPENAPI_MISSING')
    await run(dir, 'openapi')
    const fresh = await read(dir, 'openapi.json')
    const ok = await run(dir, 'openapi', '--check')
    expect(ok.data).toMatchObject({ output: 'openapi.json', upToDate: true })
    expect(await read(dir, 'openapi.json')).toBe(fresh)

    const stale = JSON.parse(fresh)
    delete stale.paths['/books']
    stale.paths['/old'] = { get: { responses: {} } }
    stale.paths['/loans'].post.summary = 'changed by hand'
    await write(dir, 'openapi.json', `${JSON.stringify(stale, null, 2)}\n`)
    const failed = await run(dir, 'openapi', '--check')
    expect(failed.ok).toBe(false)
    expect(failed.error.code).toBe('OPENAPI_OUTDATED')
    expect(failed.error.details.removed).toContain('GET /old')
    expect(failed.error.details.added).toEqual(expect.arrayContaining(['GET /books']))
    expect(failed.error.details.changed).toContain('POST /loans')
    // --check never writes
    expect(JSON.parse(await read(dir, 'openapi.json')).paths['/old']).toBeDefined()
    const text = await tmn(['openapi', '--check'], { cwd: dir })
    expect(text.code).toBe(1)
    expect(text.out + text.err).toContain('- GET /old')
  }, 60_000)

  it('says so when the API reference is switched off', async () => {
    const dir = await bare()
    const app = await read(dir, 'src/app.ts')
    await write(dir, 'src/app.ts', app.replace(/docs: \{[^}]*\}/, 'docs: { enabled: false }'))
    expect((await run(dir, 'openapi')).error.code).toBe('DOCS_DISABLED')
  }, 60_000)
})

describe('tmn graph', () => {
  it('shows which module imports which', async () => {
    const dir = await library()
    await write(
      dir,
      'src/modules/loans/loans.service.ts',
      `import { booksService } from '../books/books.service'
export const loansService = { async list() { await booksService.list(); return [] } }
`,
    )
    const r = await run(dir, 'graph')
    const loans = r.data.modules.find((m: Json) => m.name === 'loans')
    expect(loans.dependsOn).toEqual([
      { module: 'books', via: ['loans.service.ts -> books.service.ts'] },
    ])
    expect(r.data.modules.find((m: Json) => m.name === 'books').dependsOn).toEqual([])
    expect(r.data.cycles).toEqual([])
    const text = await tmn(['graph'], { cwd: dir })
    expect(text.out).toContain('loans -> books')
    const mermaid = await tmn(['graph', '--mermaid'], { cwd: dir })
    expect(mermaid.out).toContain('flowchart LR')
    expect(mermaid.out).toContain('loans --> books')
  }, 60_000)

  it('reports a loop between modules', async () => {
    const dir = await library()
    await write(
      dir,
      'src/modules/loans/loans.service.ts',
      `import { booksService } from '../books/books.service'\nexport const loansService = { booksService }\n`,
    )
    await write(
      dir,
      'src/modules/books/books.service.ts',
      `import { loansService } from '../loans/loans.service'\nexport const booksService = { loansService }\n`,
    )
    const r = await run(dir, 'graph')
    expect(r.data.cycles).toHaveLength(1)
    expect([...r.data.cycles[0]].sort()).toEqual(['books', 'loans'])
  })

  it('does not count a test file as a dependency of its module', async () => {
    const dir = await library()
    await write(
      dir,
      'src/modules/books/books.test.ts',
      `import { loansService } from '../loans/loans.service'\nexport const used = loansService\n`,
    )
    const r = await run(dir, 'graph')
    expect(r.data.cycles).toEqual([])
    expect(r.data.modules.find((m: Json) => m.name === 'books').dependsOn).toEqual([])
  })
})

describe('tmn doctor', () => {
  const failed = (r: Json) => r.error.details.checks.filter((c: Json) => c.status === 'error')

  it('passes on a healthy app', async () => {
    const dir = await library()
    const r = await run(dir, 'doctor')
    expect(r.ok).toBe(true)
    const status = Object.fromEntries(r.data.checks.map((c: Json) => [c.id, c.status]))
    expect(status).toMatchObject({
      'module-files': 'ok',
      'routes-no-database': 'ok',
      'module-imports': 'ok',
      'circular-imports': 'ok',
      'module-loops': 'ok',
      app: 'ok',
      ready: 'ok',
    })
  }, 60_000)

  it('warns about a loop between modules that has no circular file import', async () => {
    const dir = await library()
    // books.schema -> loans.schema and loans.service -> books.service: no file cycle, but a module loop
    await write(
      dir,
      'src/modules/books/books.schema.ts',
      `import { t } from 'temenos'\nimport { LoansItem } from '../loans/loans.schema'\nexport const BooksItem = t.Object({ id: t.String(), loan: t.Optional(LoansItem) })\n`,
    )
    await write(
      dir,
      'src/modules/loans/loans.service.ts',
      `import { booksService } from '../books/books.service'\nexport const loansService = { booksService, list: () => [] }\n`,
    )
    const r = await run(dir, 'doctor', '--static')
    const check = (r.ok ? r.data : r.error.details).checks.find(
      (c: Json) => c.id === 'module-loops',
    )
    expect(check.status).toBe('warn')
    expect(check.message).toContain('modules depend on each other')
    const circular = (r.ok ? r.data : r.error.details).checks.find(
      (c: Json) => c.id === 'circular-imports',
    )
    expect(circular.status).toBe('ok')
  }, 60_000)

  it('warns that state is kept per instance until @temenosjs/redis is installed', async () => {
    const dir = await library()
    const warned = async () =>
      (await run(dir, 'doctor', '--static')).data.checks.find((c: Json) => c.id === 'shared-state')
    expect(await warned()).toMatchObject({ status: 'warn' })
    await write(dir, 'package.json', JSON.stringify({ dependencies: { '@temenosjs/redis': '*' } }))
    expect(await warned()).toMatchObject({ status: 'ok' })
    await write(
      dir,
      'package.json',
      JSON.stringify({ dependencies: { '@temenosjs/memcached': '*' } }),
    )
    expect(await warned()).toMatchObject({ status: 'ok' })
    await write(
      dir,
      'package.json',
      JSON.stringify({ dependencies: { '@temenosjs/cloudflare-kv': '*' } }),
    )
    expect(await warned()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('Cloudflare KV'),
    })
  })

  it('warns when the app is deployed behind a proxy it does not trust', async () => {
    const dir = await library()
    const proxy = async (...flags: string[]) => {
      const r = await run(dir, 'doctor', ...flags)
      return (r.data ?? r.error.details).checks.find((c: Json) => c.id === 'trust-proxy')
    }
    // no deployment files: nothing to say
    expect(await proxy('--static')).toMatchObject({ status: 'ok' })
    await mkdir(join(dir, 'infra/k8s/base'), { recursive: true })
    await write(dir, 'infra/k8s/base/deployment.yaml', 'kind: Deployment\n')
    expect(await proxy('--static')).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('TRUST_PROXY=1'),
    })
    await write(dir, 'infra/k8s/base/configmap.yaml', 'data:\n  TRUST_PROXY: "1"\n')
    expect(await proxy('--static')).toMatchObject({ status: 'ok' })
  })

  it('reads trustProxy from the loaded app', async () => {
    const dir = await bare()
    await write(dir, 'fly.toml', 'app = "library"\n')
    await write(
      dir,
      'src/app.ts',
      `import { createApp } from 'temenos'\nexport const app = createApp({ security: { trustProxy: 2 } })\n`,
    )
    const r = await run(dir, 'doctor')
    const check = (r.data ?? r.error.details).checks.find((c: Json) => c.id === 'trust-proxy')
    expect(check).toMatchObject({ status: 'ok', message: expect.stringContaining('2 proxies') })
  }, 60_000)

  it('reads the plugins the loaded app adds, not only package.json', async () => {
    const dir = await bare()
    const pkg = JSON.parse(await read(dir, 'package.json'))
    pkg.dependencies = {
      ...pkg.dependencies,
      '@temenosjs/redis': '*',
      '@temenosjs/pg-boss': '*',
      '@temenosjs/bullmq': '*',
    }
    await write(dir, 'package.json', JSON.stringify(pkg))
    await write(dir, 'drizzle.config.ts', "export default { dialect: 'postgresql' }\n")
    // stand-ins named like the official plugins: Redis only when REDIS_URL is set, bullmq always
    await write(
      dir,
      'src/app.ts',
      `import { Cache, createApp, definePlugin, Queue } from 'temenos'
const redis = definePlugin({ name: 'redis', provides: Cache, setup: ({ provide }) => provide(Cache, { get: async () => undefined, set: async () => {}, delete: async () => {} }) })
const bullmq = definePlugin({ name: 'bullmq', provides: Queue, setup: ({ provide }) => provide(Queue, { add: async () => {}, process: () => {} } as never) })
const app = createApp().use(bullmq())
if (process.env.REDIS_URL) app.use(redis())
export { app }
`,
    )
    const check = async (id: string) => {
      const r = await run(dir, 'doctor')
      return (r.data ?? r.error.details).checks.find((c: Json) => c.id === id)
    }
    expect(await check('shared-state')).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('@temenosjs/redis is installed, but the app did not add it'),
    })
    const database = await check('database')
    expect(database.message).toContain('bullmq')
    expect(database.message).not.toContain('pg-boss')
    await write(dir, '.env', 'REDIS_URL=redis://localhost:6379\n')
    expect(await check('shared-state')).toMatchObject({
      status: 'ok',
      message: 'rate limits, idempotency keys and the cache are shared through Redis',
    })
  }, 60_000)

  it('checks that payments, ai, search and realtime calls have what they need', async () => {
    const dir = await library()
    const providers = async () => {
      const r = await run(dir, 'doctor', '--static')
      return (r.data ?? r.error.details).checks.find((c: Json) => c.id === 'providers')
    }
    expect(await providers()).toMatchObject({ status: 'skipped' })
    await write(
      dir,
      'src/billing.ts',
      "import { payments } from 'temenos'\nexport const pay = () => payments.checkout({} as never)\n",
    )
    expect(await providers()).toMatchObject({
      status: 'error',
      message: expect.stringContaining('tmn add stripe'),
    })
    await write(
      dir,
      'src/billing.ts',
      "import { subscriptions } from 'temenos'\nexport const stop = () => subscriptions.cancel('sub_1')\n",
    )
    expect(await providers()).toMatchObject({ status: 'error' })
    // an app's own `subscriptions` is not ours
    await write(
      dir,
      'src/billing.ts',
      "import { t } from 'temenos'\nimport { subscriptions } from './own'\nexport const s = [t, subscriptions.get('x')]\n",
    )
    expect(await providers()).toMatchObject({ status: 'skipped' })
    await write(
      dir,
      'src/billing.ts',
      "import { payments } from 'temenos'\nexport const pay = () => payments.checkout({} as never)\n",
    )
    await write(
      dir,
      'package.json',
      JSON.stringify({ dependencies: { '@temenosjs/razorpay': '*' } }),
    )
    expect(await providers()).toMatchObject({ status: 'ok' })
    await write(
      dir,
      'src/blurb.ts',
      "import { ai } from 'temenos'\nexport const blurb = () => ai.generate({ prompt: 'x' })\n",
    )
    expect(await providers()).toMatchObject({
      status: 'error',
      message: expect.stringContaining('tmn add anthropic'),
    })
    await write(
      dir,
      'package.json',
      JSON.stringify({ dependencies: { '@temenosjs/razorpay': '*', '@temenosjs/openai': '*' } }),
    )
    expect(await providers()).toMatchObject({ status: 'ok' })
    await write(
      dir,
      'src/find.ts',
      "import { search } from 'temenos'\nexport const find = () => search.query({} as never)\n",
    )
    expect(await providers()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('tmn add meilisearch'),
    })
    await write(
      dir,
      'package.json',
      JSON.stringify({
        dependencies: {
          '@temenosjs/razorpay': '*',
          '@temenosjs/openai': '*',
          '@temenosjs/typesense': '*',
        },
      }),
    )
    expect(await providers()).toMatchObject({ status: 'ok' })
    await write(
      dir,
      'src/live.ts',
      "import { realtime } from 'temenos'\nexport const live = () => realtime.publish({} as never, {})\n",
    )
    expect(await providers()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('one process'),
    })
  })

  it('plugin-versions: a plugin fits when its temenos peer range takes the installed temenos', async () => {
    const dir = await bare()
    const own = JSON.parse(await Bun.file(join(import.meta.dir, '../package.json')).text()).version
    const [major, minor] = own.split('.')
    const plugin = async (name: string, version: string, temenos: string) => {
      const folder = join(dir, 'node_modules/@temenosjs', name)
      await Bun.write(
        join(folder, 'package.json'),
        JSON.stringify({ name: `@temenosjs/${name}`, version, peerDependencies: { temenos } }),
      )
    }
    // a plugin's own version differs from temenos's (a release patch-bumps plugins); that is fine
    await plugin('loans-a', '0.0.9', `^${major}.${minor}.0-0`)
    await plugin('loans-b', '0.0.9', '^0.0.1')
    const pkg = JSON.parse(await read(dir, 'package.json'))
    pkg.dependencies['@temenosjs/loans-a'] = '^0'
    await write(dir, 'package.json', JSON.stringify(pkg))
    const check = async () =>
      (await run(dir, 'doctor', '--static')).data.checks.find(
        (c: Json) => c.id === 'plugin-versions',
      )
    expect(await check()).toMatchObject({
      status: 'ok',
      message: expect.stringContaining('1 official plugin'),
    })
    pkg.dependencies['@temenosjs/loans-b'] = '^0'
    await write(dir, 'package.json', JSON.stringify(pkg))
    expect(await check()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining('@temenosjs/loans-b 0.0.9 needs temenos ^0.0.1'),
    })
  })

  it('plugin-packages: names a driver outside the versions its plugin was tested with', async () => {
    const dir = await bare()
    const install = (name: string, version: string, peerDependencies = {}) =>
      Bun.write(
        join(dir, 'node_modules', name, 'package.json'),
        JSON.stringify({ name, version, peerDependencies }),
      )
    // a peer that is not installed (an optional one) is no problem
    await install('@temenosjs/loans-a', '1.0.0', { 'books-driver': '>=6 <9', 'fines-driver': '^1' })
    const pkg = JSON.parse(await read(dir, 'package.json'))
    pkg.dependencies['@temenosjs/loans-a'] = '^1'
    await write(dir, 'package.json', JSON.stringify(pkg))
    const check = async () =>
      (await run(dir, 'doctor', '--static')).data.checks.find(
        (c: Json) => c.id === 'plugin-packages',
      )
    await install('books-driver', '8.0.0')
    expect(await check()).toMatchObject({ status: 'ok' })
    await install('books-driver', '9.0.0')
    expect(await check()).toMatchObject({
      status: 'warn',
      message: expect.stringContaining(
        '@temenosjs/loans-a works with books-driver >=6 <9, and 9.0.0 is installed',
      ),
    })
  })

  it('--static reads the source only', async () => {
    const dir = await library()
    await write(dir, 'src/app.ts', `throw new Error('would fail to load')\n`)
    const r = await run(dir, 'doctor', '--static')
    expect(r.ok).toBe(true)
    expect(r.data.checks.find((c: Json) => c.id === 'app').status).toBe('skipped')
  })

  it('flags a missing or extra file in a module', async () => {
    const dir = await library()
    await rm(join(dir, 'src/modules/books/books.test.ts'))
    await write(dir, 'src/modules/books/helpers.ts', 'export {}\n')
    const r = await run(dir, 'doctor', '--static')
    expect(r.error.code).toBe('DOCTOR_FAILED')
    const message = failed(r).find((c: Json) => c.id === 'module-files').message
    expect(message).toContain('missing books.test.ts')
    expect(message).toContain('unexpected helpers.ts')
  })

  it('flags routes that reach for the database', async () => {
    const dir = await library()
    await write(
      dir,
      'src/modules/books/books.routes.ts',
      `import { eq } from 'drizzle-orm'\nimport { routes } from 'temenos'\nexport const booksRoutes = routes('/books')\nvoid eq\n`,
    )
    const r = await run(dir, 'doctor', '--static')
    expect(failed(r).map((c: Json) => c.id)).toEqual(['routes-no-database'])
    expect(failed(r)[0].message).toContain('books.routes.ts')
  })

  it("flags another module's routes file or helper being imported", async () => {
    const dir = await library()
    await write(
      dir,
      'src/modules/loans/loans.service.ts',
      `import { booksRoutes } from '../books/books.routes'\nexport const loansService = { booksRoutes }\n`,
    )
    const r = await run(dir, 'doctor', '--static')
    expect(failed(r).map((c: Json) => c.id)).toEqual(['module-imports'])
    expect(failed(r)[0].message).toContain('loans.service.ts imports modules/books/books.routes.ts')
  })

  it('flags circular imports, but not type-only ones', async () => {
    const dir = await library()
    await write(
      dir,
      'src/common-a.ts',
      `import { b } from './common-b'\nexport const a = () => b\n`,
    )
    await write(
      dir,
      'src/common-b.ts',
      `import type { a } from './common-a'\nexport const b = 1\nexport type A = typeof a\n`,
    )
    expect((await run(dir, 'doctor', '--static')).ok).toBe(true)
    await write(
      dir,
      'src/common-b.ts',
      `import { a } from './common-a'\nexport const b = () => a\n`,
    )
    const r = await run(dir, 'doctor', '--static')
    expect(failed(r).map((c: Json) => c.id)).toEqual(['circular-imports'])
    expect(failed(r)[0].message).toMatch(/common-a\.ts <-> common-b\.ts/)
  })

  it('reports an app that does not load (for example a missing env value)', async () => {
    const dir = await library()
    await write(
      dir,
      'src/app.ts',
      `throw new Error('Invalid environment: DATABASE_URL is required')\n`,
    )
    const r = await run(dir, 'doctor')
    expect(r.error.code).toBe('DOCTOR_FAILED')
    expect(failed(r).map((c: Json) => c.id)).toEqual(['app'])
    expect(failed(r)[0].message).toContain('DATABASE_URL is required')
  }, 60_000)

  it('prints one line per check for people and exits 1 on a failure', async () => {
    const dir = await library()
    await rm(join(dir, 'src/modules/books/books.test.ts'))
    const r = await tmn(['doctor', '--static'], { cwd: dir })
    expect(r.code).toBe(1)
    expect(r.out).toContain('FAIL  module-files: modules/books: missing books.test.ts')
    expect(r.out).toContain('ok    circular-imports')
    expect(r.err).toContain('DOCTOR_FAILED')
  })
})
