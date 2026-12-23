import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { KITS } from '../src/cli/client-kits'
import { clientTypes, writeClientTypes } from '../src/cli/client-types'
import { addReactRoute, watchClients } from '../src/cli/commands/client'
import { loadProjectConfig } from '../src/cli/config'
import { addClient } from '../src/cli/gen/ast'
import { exec, GENERATED, REPO, read, scaffold, tempDir, tmn } from './helpers/scaffold'

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

async function write(dir: string, path: string, text: string) {
  await mkdir(dirname(join(dir, path)), { recursive: true })
  await writeFile(join(dir, path), text)
}

const ROUTES = `import { errors, routes, t } from 'temenos'

const LoanError = errors({ ALREADY_BORROWED: [409, 'This book is on loan'] })
enum Shelf { Top = 'top', Low = 'low' }
type MemberId = string & { readonly __brand: 'member' }
class Money { constructor(readonly cents: number) {} toJSON() { return String(this.cents) } }

export const loansRoutes = routes('/loans', { public: true, errors: LoanError })
  .get('/', () => ({
    at: new Date(0),
    shelf: Shelf.Top as Shelf,
    member: 'm1' as MemberId,
    fine: new Money(5),
    pages: [1, 2] as [number, number],
    note: undefined as string | undefined,
    due: null as Date | null,
  }))
  .post('/', ({ body }) => body.bookId, {
    body: t.Object({ bookId: t.String(), from: t.Optional(t.Date()), cover: t.Optional(t.File()) }),
  })
  .delete('/:id', () => {}, { params: t.Object({ id: t.String() }) })
  .get('/ticks', async function* () { yield { tick: 1, at: new Date(0) } })
  .get('/raw', () => new Response('x'))
  .ws('/live', { body: t.Object({ text: t.String() }), message() {} })
`

let dir = ''
beforeAll(async () => {
  dir = await scaffold('client-api', [
    '--database',
    'none',
    '--auth',
    'none',
    '--queue',
    'none',
    '--yes',
  ])
  await write(dir, 'src/modules/loans/loans.routes.ts', ROUTES)
  const app = await read(dir, 'src/app.ts')
  await write(
    dir,
    'src/app.ts',
    `import { loansRoutes } from './modules/loans/loans.routes'\n${app.replace(/^\}\)$/m, '}).use(loansRoutes)')}`,
  )
})

const flat = (text: string) => text.replace(/\s+/g, ' ')

describe('the types of the API', () => {
  it('are what a site sends and gets, in a file that imports nothing', async () => {
    const { source, problems } = await clientTypes(dir, join(dir, 'src/app.ts'))
    expect(problems).toEqual([])
    expect(source).not.toMatch(/import|temenos:|Bun\./)
    const text = flat(source)
    // an answer is JSON: dates and toJSON() values are strings, enums and brands plain text
    expect(text).toContain(
      '200: { at: string; shelf: "low" | "top"; member: string; fine: string; pages: [number, number]; note: string | undefined; due: string | null; };',
    )
    expect(text).toContain('body: { bookId: string; from?: string | Date | undefined; cover?: File')
    expect(text).toContain('400: ValidationFailure;')
    expect(text).toContain('code: "ALREADY_BORROWED";')
    expect(text).toContain('204: null;')
    expect(text).toContain('AsyncGenerator<{ tick: number; at: string; }, void, unknown>')
    // connectSocket() is for these
    expect(text).not.toContain('subscribe')
    // nothing is left behind in the project
    expect((await readdir(dir)).filter((name) => name.startsWith('.temenos'))).toEqual([])
  }, 30_000)

  it('work with apiClient() in a site that knows nothing of Bun or the API', async () => {
    const { source } = await clientTypes(dir, join(dir, 'src/app.ts'))
    const site = await tempDir('site')
    await write(site, 'api.gen.ts', source)
    await write(
      site,
      'page.ts',
      `import { type ApiData, apiClient, unwrap } from 'temenos/frontend'
import type { Api } from './api.gen'
const api = apiClient<Api>()
export type Loan = ApiData<typeof api.loans.get>
export async function page() {
  const loan: Loan = await unwrap(api.loans.get())
  const shelf: 'top' | 'low' = loan.shelf
  const gone: null = await unwrap(api.loans({ id: '1' }).delete())
  const { error } = await api.loans.post({ bookId: 'b', from: '2026-12-23', cover: new File([], 'c') })
  if (error?.status === 400) return error.value.fields[0]?.path
  if (error?.status === 409) { const code: 'ALREADY_BORROWED' = error.value.code; return code }
  for await (const { tick } of await unwrap(api.loans.ticks.get())) tick.toFixed()
  // @ts-expect-error bookId is missing
  await api.loans.post({})
  // @ts-expect-error there is no such route
  await api.members.get()
  return loan.at.slice(0, 10) + shelf + gone
}
`,
    )
    await write(
      site,
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          paths: { 'temenos/frontend': [join(REPO, 'packages/temenos/src/frontend/index.ts')] },
        },
        files: ['page.ts'],
      }),
    )
    const r = await exec(
      ['bun', '--bun', join(REPO, 'node_modules/typescript/bin/tsc'), '-p', '.'],
      site,
    )
    expect(r.text.trim()).toBe('')
  }, 30_000)

  it('report a route file that does not compile, and keep the last good file', async () => {
    const broken = join(dir, 'src/broken.ts')
    await writeFile(broken, 'export const app: { nope: true } = { nope: true }\n')
    try {
      await expect(clientTypes(dir, broken)).rejects.toThrow('could not be read')
    } finally {
      await rm(broken)
    }
  }, 30_000)
})

describe('tmn client <folder>', () => {
  const site = async (packages: Record<string, string>, files: Record<string, string> = {}) => {
    const root = await tempDir('kit')
    await write(
      root,
      'package.json',
      `${JSON.stringify({ name: 'web', dependencies: packages }, null, 2)}\n`,
    )
    for (const [path, text] of Object.entries(files)) await write(root, path, text)
    return root
  }
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
  const json = async (...argv: string[]): Promise<any> =>
    JSON.parse((await tmn(['client', ...argv, '--json'], { cwd: dir })).out)

  it.each(KITS.map((kit) => [kit.id, kit] as const))(
    'writes the files of %s',
    async (id, kit) => {
      const root = await site({ [kit.packages[0] as string]: '^1', vite: '^8' }, { 'src/x.ts': '' })
      const r = await json(root)
      expect(r.data).toMatchObject({ kit: id, kept: [], problems: [] })
      const pkg = JSON.parse(await read(root, 'package.json'))
      expect(Object.keys(pkg.dependencies)).toContain('temenos')
      expect(pkg.dependencies['@elysiajs/eden']).toBe('^1.4')
      const written = (r.data.created as string[]).map((path) => join(dir, path))
      expect(written.every((path) => existsSync(path))).toBe(true)
      if (id !== 'vite') {
        const proxies = await Promise.all(written.map((path) => Bun.file(path).text()))
        expect(proxies.filter((text) => text.includes('apiProxy()'))).toHaveLength(1)
      }
      expect(r.data.example).toContain('api')
      expect(r.data.example).not.toContain('<route>')
      expect((await loadProjectConfig(dir)).file).toBeDefined()
      expect(await read(dir, 'temenos.config.ts')).toContain('api.gen.ts')
    },
    30_000,
  )

  it('leaves files alone that are yours, until --force', async () => {
    const root = await site({ astro: '^7' }, { 'src/lib/api.ts': '// mine\n' })
    const first = await json(root)
    expect(first.data.kept).toHaveLength(1)
    expect(await read(root, 'src/lib/api.ts')).toBe('// mine\n')
    const second = await json(root, '--force')
    expect(second.data.kept).toEqual([])
    expect(await read(root, 'src/lib/api.ts')).toContain('apiFor')
  }, 30_000)

  it('explains a missing site, an unknown kit and the wrong folder', async () => {
    expect((await json('../nowhere')).error.code).toBe('NO_SITE')
    expect((await json('.')).error.message).toContain('not of the API')
    const root = await site({})
    expect((await json(root, '--kit', 'nope')).error.message).toContain('tanstack-start')
    expect((await json(root)).data.notes[0]).toContain('return proxy(request)')
  }, 30_000)

  it('knows the port of the API and the paths of Better Auth', () => {
    const next = KITS[0]?.plan({ dir, devUrl: 'http://localhost:4000', keep: ['/api/auth'] })
    expect(next?.files[1]?.content).toContain(
      "apiProxy({ devUrl: 'http://localhost:4000', keep: ['/api/auth'] })",
    )
  })
})

describe('keeping the types current', () => {
  it('writes only what changed, checks without writing, and skips a site that is not here', async () => {
    const root = await tempDir('current')
    const file = join(root, 'api.gen.ts')
    expect((await writeClientTypes('a', [file], true)).changed).toEqual([file])
    expect(existsSync(file)).toBe(false)
    expect((await writeClientTypes('a', [file])).changed).toEqual([file])
    expect((await writeClientTypes('a', [file])).changed).toEqual([])
    const away = join(root, 'away/api.gen.ts')
    expect((await writeClientTypes('a', [away])).missing).toEqual([away])
  })

  it('--check fails in CI when a file is old, and --out writes one anywhere', async () => {
    const root = await tempDir('out')
    const file = join(root, 'lib/api.gen.ts')
    const run = (...argv: string[]) => tmn(['client', '--out', file, ...argv], { cwd: dir })
    expect((await run('--check')).code).toBe(1)
    expect((await run()).code).toBe(0)
    expect((await run('--check')).code).toBe(0)
  }, 30_000)

  it('tmn dev writes them again when a route changes', async () => {
    const root = await tempDir('watched')
    const file = join(root, 'api.gen.ts')
    const config = await loadProjectConfig(dir)
    const lines: string[] = []
    const stop = watchClients({ ...config, clients: [file] }, (line) => void lines.push(line))
    const until = async (text: string) => {
      for (let i = 0; i < 150; i++) {
        if (existsSync(file) && (await Bun.file(file).text()).includes(text)) return true
        await Bun.sleep(100)
      }
      return false
    }
    try {
      expect(await until('ALREADY_BORROWED')).toBe(true)
      await write(
        dir,
        'src/modules/loans/loans.routes.ts',
        ROUTES.replaceAll('ALREADY_BORROWED', 'ON_LOAN'),
      )
      expect(await until('ON_LOAN')).toBe(true)
      expect(lines.join('\n')).toContain('updated')
    } finally {
      stop()
      await write(dir, 'src/modules/loans/loans.routes.ts', ROUTES)
    }
  }, 40_000)
})

describe('editing the files of a project', () => {
  it('adds a site to temenos.config.ts once', () => {
    const file = 'temenos.config.ts'
    const empty = "export default defineProjectConfig({\n  validation: 'zod',\n})\n"
    const one = addClient(file, empty, '../web/api.gen.ts')
    expect(one).toContain("  clients: ['../web/api.gen.ts'],")
    expect(addClient(file, one, '../web/api.gen.ts')).toBe(one)
    expect(addClient(file, one, '../admin/api.gen.ts')).toContain(
      "['../web/api.gen.ts', '../admin/api.gen.ts']",
    )
  })

  it("adds the route to React Router's routes.ts, and gives up on a shape it does not know", () => {
    const one = `import { type RouteConfig, index } from "@react-router/dev/routes";

export default [index("routes/home.tsx")] satisfies RouteConfig;
`
    const next = addReactRoute(one)
    expect(next).toContain('import { type RouteConfig, index, route } from')
    expect(next).toContain('[route("api/*", "routes/api.$.ts"), index("routes/home.tsx")]')
    expect(addReactRoute(next as string)).toBe(next as string)
    const lines =
      "import { index, route } from '@react-router/dev/routes'\nexport default [\n  index('a.tsx'),\n]\n"
    expect(addReactRoute(lines)).toContain(
      "[\n  route('api/*', 'routes/api.$.ts'),\n  index('a.tsx'),",
    )
    expect(addReactRoute('export default flatRoutes()')).toBeUndefined()
  })
})
