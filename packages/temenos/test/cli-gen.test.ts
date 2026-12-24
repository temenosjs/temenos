import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addImport, addObjectEntry, addUse, declares } from '../src/cli/gen/ast'
import { camel, pascal, snake, title } from '../src/cli/gen/names'
import {
  DATABASE_URL,
  databaseReachable,
  exec,
  GENERATED,
  linkToRepo,
  read,
  scaffold,
  tempDir,
  tmn,
  typecheck,
} from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

describe('names', () => {
  it('turns a name into the forms code needs', () => {
    expect(camel('send-reminder')).toBe('sendReminder')
    expect(camel('SEND_REMINDER')).toBe('sendReminder')
    expect(pascal('loan.created')).toBe('LoanCreated')
    expect(pascal('loan-fines')).toBe('LoanFines')
    expect(snake('loan-fines')).toBe('loan_fines')
    expect(title('loan-fines')).toBe('Loan fines')
  })
})

describe('addUse()', () => {
  const app = `import { createApp } from 'temenos'
import { a } from './a'

export const app = createApp({ docs: { enabled: false } })
  .use(a)
  // the rest
  .use(b)

export type App = typeof app
`
  it('adds .use() at the end of a multi-line chain, with the same indent', () => {
    const out = addUse('app.ts', app, 'app', 'loansRoutes')
    expect(out).toContain('  .use(b)\n  .use(loansRoutes)\n\nexport type App')
  })

  it('adds it inline to a chain written on one line, and to a bare createApp()', () => {
    expect(addUse('x.ts', 'export const app = createApp().use(a)\n', 'app', 'b')).toBe(
      'export const app = createApp().use(a).use(b)\n',
    )
    expect(addUse('x.ts', 'export const app = createApp()\n', 'app', 'b')).toBe(
      'export const app = createApp().use(b)\n',
    )
  })

  it('goes before the named plugins and before every module, whichever comes first', () => {
    const imports = `import { jwt } from '@temenosjs/jwt'\nimport { booksRoutes } from './modules/books/books.routes'\n`
    const position = { before: ['jwt'] }
    const app = (chain: string) => `${imports}export const app = createApp()${chain}\n`
    expect(
      addUse('x.ts', app('.use(jwt({})).use(booksRoutes)'), 'app', 'drizzle(db)', position),
    ).toBe(app('.use(drizzle(db)).use(jwt({})).use(booksRoutes)'))
    expect(
      addUse('x.ts', app('.use(sentry()).use(booksRoutes)'), 'app', 'drizzle(db)', position),
    ).toBe(app('.use(sentry()).use(drizzle(db)).use(booksRoutes)'))
    expect(addUse('x.ts', app('.use(sentry())'), 'app', 'drizzle(db)', position)).toBe(
      app('.use(sentry()).use(drizzle(db))'),
    )
  })

  it('does nothing when it is already there', () => {
    const once = addUse('app.ts', app, 'app', 'b')
    expect(once).toBe(app)
    expect(addUse('app.ts', addUse('app.ts', app, 'app', 'c'), 'app', 'c')).toBe(
      addUse('app.ts', app, 'app', 'c'),
    )
  })

  it('works with non-ASCII text before the chain, a semicolon style, and a non-exported const', () => {
    const source = `// café — ünïcode ✓\nconst app = createApp()\n  .use(a);\n`
    const out = addUse('app.ts', source, 'app', 'b')
    expect(out).toBe(`// café — ünïcode ✓\nconst app = createApp()\n  .use(a)\n  .use(b);\n`)
  })

  it.each([
    ['no such constant', 'export const other = createApp()\n', /no top-level 'const app/],
    [
      'an app built in steps',
      'const base = createApp()\nexport const app = base\n',
      /not a plain call chain/,
    ],
    [
      'an assertion on the chain',
      'export const app = createApp() as never\n',
      /not a plain call chain/,
    ],
    ['a file that does not parse', 'export const app = createApp(\n', /does not parse/],
  ])('refuses %s, naming the file and the line to add by hand', (_name, source, message) => {
    let error: Error | undefined
    try {
      addUse('src/app.ts', source, 'app', 'loansRoutes')
    } catch (e) {
      error = e as Error
    }
    expect(error).toMatchObject({ code: 'CANNOT_EDIT' })
    expect(error?.message).toContain('src/app.ts')
    expect(error?.message).toMatch(message)
    expect(error?.message).toContain('.use(loansRoutes)')
  })
})

describe('addImport()', () => {
  it('adds a new import after the last one, in the file style', () => {
    expect(addImport('a.ts', "import { x } from 'x'\n\nconst y = 1\n", './m', ['z'])).toBe(
      "import { x } from 'x'\nimport { z } from './m'\n\nconst y = 1\n",
    )
    expect(addImport('a.ts', "import { x } from 'x';\nconst y = 1\n", './m', ['z'])).toContain(
      "from './m';",
    )
    expect(addImport('a.ts', 'const y = 1\n', './m', ['z'])).toBe(
      "import { z } from './m'\nconst y = 1\n",
    )
  })

  it('adds only the missing names to an import from the same module', () => {
    expect(addImport('a.ts', "import { a, b } from 'temenos'\n", 'temenos', ['b', 'c'])).toBe(
      "import { a, b, c } from 'temenos'\n",
    )
    const same = "import { a } from 'temenos'\n"
    expect(addImport('a.ts', same, 'temenos', ['a'])).toBe(same)
  })

  it('does not add to a type-only import', () => {
    expect(addImport('a.ts', "import type { A } from 'temenos'\n", 'temenos', ['b'])).toBe(
      "import type { A } from 'temenos'\nimport { b } from 'temenos'\n",
    )
  })
})

describe('addObjectEntry()', () => {
  const schema = `export const LoansError = errors({
  LIMIT_REACHED: [409, 'Too many'],
})
`
  it('adds an entry after the last, with and without a trailing comma', () => {
    expect(addObjectEntry('s.ts', schema, 'LoansError', 'LATE', "[400, 'Late']")).toBe(
      `export const LoansError = errors({\n  LIMIT_REACHED: [409, 'Too many'],\n  LATE: [400, 'Late'],\n})\n`,
    )
    const noComma = schema.replace("'Too many'],", "'Too many']")
    expect(addObjectEntry('s.ts', noComma, 'LoansError', 'LATE', "[400, 'Late']")).toContain(
      "[409, 'Too many'],\n  LATE: [400, 'Late'],\n})",
    )
  })

  it('fills an empty object', () => {
    expect(addObjectEntry('s.ts', 'export const E = errors({})\n', 'E', 'A', '[400, "x"]')).toBe(
      'export const E = errors({\n  A: [400, "x"],\n})\n',
    )
  })

  it('refuses a key that is there, and an object that is not a call with an object', () => {
    expect(() =>
      addObjectEntry('s.ts', schema, 'LoansError', 'LIMIT_REACHED', '[400, "x"]'),
    ).toThrow(/already has/)
    expect(() => addObjectEntry('s.ts', 'export const E = 5\n', 'E', 'A', 'x')).toThrow(
      /not a call/,
    )
  })
})

describe('declares()', () => {
  it('sees exported and plain top-level constants', () => {
    expect(declares('export const a = 1\nconst b = 2\n', 'a')).toBe(true)
    expect(declares('export const a = 1\nconst b = 2\n', 'b')).toBe(true)
    expect(declares('export const a = 1\n', 'c')).toBe(false)
  })
})

// ---- the command, on a new app with no database ---------------------------------------------------------------

let dir: string
let cwd: string
beforeAll(async () => {
  cwd = await tempDir('gen')
  const r = await tmn(
    [
      'new',
      'shelf',
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
      '--no-git',
      '--json',
    ],
    { cwd },
  )
  expect(r.code).toBe(0)
  dir = join(cwd, 'shelf')
  await linkToRepo(dir)
})
afterAll(async () => {
  await rm(cwd, { recursive: true, force: true })
})

const gen = (...args: string[]) => tmn(['gen', ...args, '--json'], { cwd: dir })
const ok = async (...args: string[]) => {
  const r = await gen(...args)
  expect(JSON.parse(r.out)).toMatchObject({ ok: true })
  return JSON.parse(r.out).data as Json
}
const error = async (...args: string[]) => JSON.parse((await gen(...args)).out).error as Json

describe('tmn gen module', () => {
  it('writes the four files and registers the routes in app.ts', async () => {
    const d = await ok('module', 'loans')
    expect(d.created.sort()).toEqual([
      'src/modules/loans/loans.routes.ts',
      'src/modules/loans/loans.schema.ts',
      'src/modules/loans/loans.service.ts',
      'src/modules/loans/loans.test.ts',
    ])
    // no database in this app, so there is no schema index to register in
    expect(d.changed).toEqual(['src/app.ts'])
    const app = await read(dir, 'src/app.ts')
    expect(app).toContain("import { loansRoutes } from './modules/loans/loans.routes'")
    expect(app).toContain('})\n  .use(loansRoutes)\n')
    const routes = await read(dir, 'src/modules/loans/loans.routes.ts')
    expect(routes).toContain("routes('/loans', { tag: 'Loans' })")
    expect(routes).not.toContain('{{')
  })

  it('a second module goes after the first', async () => {
    await ok('module', 'loan-fines')
    const app = await read(dir, 'src/app.ts')
    expect(app.indexOf('.use(loansRoutes)')).toBeLessThan(app.indexOf('.use(loanFinesRoutes)'))
    expect(await read(dir, 'src/modules/loan-fines/loan-fines.routes.ts')).toContain(
      'loanFinesRoutes',
    )
  })

  it('refuses a module that exists, a bad name, and a folder that is not a project', async () => {
    expect((await error('module', 'loans')).code).toBe('EXISTS')
    expect((await error('module', 'Bad_Name')).code).toBe('USAGE')
    const outside = await tmn(['gen', 'module', 'x', '--json'], { cwd: await tempDir('outside') })
    expect(JSON.parse(outside.out).error.code).toBe('NO_PROJECT')
  })

  it('writes nothing when app.ts cannot be edited', async () => {
    const before = await read(dir, 'src/app.ts')
    await writeFile(
      join(dir, 'src/app.ts'),
      'export const app = createApp()\nexport default app\nconst x = (\n',
    )
    const e = await error('module', 'members')
    expect(e.code).toBe('CANNOT_EDIT')
    expect(existsSync(join(dir, 'src/modules/members'))).toBe(false)
    await writeFile(join(dir, 'src/app.ts'), before)
  })
})

describe('tmn gen job | event | error | guard', () => {
  it('job: appended to the service and used by the module, not by app.ts', async () => {
    const appBefore = await read(dir, 'src/app.ts')
    const d = await ok('job', 'send-reminder', '--module', 'loans')
    expect(d.changed.sort()).toEqual([
      'src/modules/loans/loans.routes.ts',
      'src/modules/loans/loans.service.ts',
    ])
    const service = await read(dir, 'src/modules/loans/loans.service.ts')
    expect(service).toContain("import { job } from 'temenos'")
    expect(service).toContain("export const sendReminder = job(\n  'send-reminder',")
    const routes = await read(dir, 'src/modules/loans/loans.routes.ts')
    expect(routes).toContain("import { loansService, sendReminder } from './loans.service'")
    expect(routes).toContain('.use(sendReminder)')
    expect(await read(dir, 'src/app.ts')).toBe(appBefore)
    expect((await error('job', 'send-reminder', '--module', 'loans')).code).toBe('EXISTS')
  })

  it('event: appended to the schema file', async () => {
    await ok('event', 'loan.created', '--module', 'loans')
    const schema = await read(dir, 'src/modules/loans/loans.schema.ts')
    expect(schema).toContain("import { t, event } from 'temenos'")
    expect(schema).toContain(
      "export const LoanCreated = event('loan.created', t.Object({ id: t.String() }))",
    )
    expect((await error('event', 'Loan Created', '--module', 'loans')).code).toBe('USAGE')
  })

  it('error: creates the module errors the first time and adds entries after', async () => {
    const first = await ok(
      'error',
      'LIMIT_REACHED',
      '--module',
      'loans',
      '--status',
      '409',
      '--message',
      'Too many loans',
    )
    expect(first.notes.join(' ')).toContain('errors: LoansError')
    await ok('error', 'ALREADY_RETURNED', '--module', 'loans')
    const schema = await read(dir, 'src/modules/loans/loans.schema.ts')
    expect(schema).toContain("import { t, event, errors } from 'temenos'")
    expect(schema).toContain("LIMIT_REACHED: [409, 'Too many loans'],")
    expect(schema).toContain("ALREADY_RETURNED: [400, 'Already returned'],")
    expect(schema.match(/export const LoansError/g)).toHaveLength(1)
    expect((await error('error', 'LIMIT_REACHED', '--module', 'loans')).code).toBe('EXISTS')
    expect((await error('error', 'limit', '--module', 'loans')).code).toBe('USAGE')
    expect((await error('error', 'X_Y', '--module', 'loans', '--status', '200')).code).toBe('USAGE')
  })

  it('guard: a function and its test in common/guards', async () => {
    const d = await ok('guard', 'owns-loan')
    expect(d.created.sort()).toEqual([
      'src/common/guards/owns-loan.test.ts',
      'src/common/guards/owns-loan.ts',
    ])
    expect(await read(dir, 'src/common/guards/owns-loan.ts')).toContain(
      'export function ownsLoan()',
    )
    expect((await error('guard', 'owns-loan')).code).toBe('EXISTS')
  })

  it('needs --module and a module that exists', async () => {
    expect((await error('job', 'x')).code).toBe('USAGE')
    expect((await error('job', 'x', '--module', 'nope')).code).toBe('NO_MODULE')
  })

  it('says what to do when the kind or the name is missing', async () => {
    expect((await error()).code).toBe('USAGE')
    expect((await error('widget', 'x')).code).toBe('USAGE')
    expect((await error('module')).code).toBe('USAGE')
  })

  it('leaves the module folder with exactly its four files', async () => {
    expect((await readdir(join(dir, 'src/modules/loans'))).sort()).toEqual([
      'loans.routes.ts',
      'loans.schema.ts',
      'loans.service.ts',
      'loans.test.ts',
    ])
  })
})

describe('tmn gen socket', () => {
  it('a new live room: schema with the channel, the socket route, its test, registered in app.ts', async () => {
    const d = await ok('socket', 'book-club')
    expect(d.created.sort()).toEqual([
      'src/modules/book-club/book-club.schema.ts',
      'src/modules/book-club/book-club.socket.test.ts',
      'src/modules/book-club/book-club.socket.ts',
    ])
    expect(d.changed).toEqual(['src/app.ts'])
    expect(await read(dir, 'src/app.ts')).toContain('.use(bookClubSocket)')
    const socket = await read(dir, 'src/modules/book-club/book-club.socket.ts')
    expect(socket).toContain(".ws('/:room/live', {")
    expect(socket).toContain('presence: true')
    // nobody is in a room until the developer writes who may be: join, send and the online list ask
    expect(socket).toContain('return false')
    expect(socket.match(/bookClubAccess\.canJoin\(/g)).toHaveLength(3)
    expect(socket.indexOf('canJoin(currentUser(), room)')).toBeLessThan(
      socket.indexOf('realtime.join(room)'),
    )
    expect(socket).not.toContain('{{')
    expect(d.notes.join(' ')).toContain("connectSocket('/book-club/<room>/live')")
  })

  it('adds to a module that exists; refuses a second socket of the same name', async () => {
    const d = await ok('socket', 'loans')
    expect(d.changed.sort()).toEqual(['src/app.ts', 'src/modules/loans/loans.schema.ts'])
    expect(await read(dir, 'src/modules/loans/loans.schema.ts')).toContain(
      'export const loansMessages = defineChannel(',
    )
    expect((await error('socket', 'loans')).code).toBe('EXISTS')
  })
})

// ---- the generated code, type-checked and run ---------------------------------------------------------------

describe('what the generators write compiles and passes', () => {
  /** What the last `gen` said to do next. */
  let notes: string[] = []
  async function everything(name: string, flags: string[], resource: boolean) {
    const app = await scaffold(name, flags)
    const run = async (...args: string[]) => {
      const r = await tmn(['gen', ...args, '--json'], { cwd: app })
      const parsed = JSON.parse(r.out)
      expect(parsed).toMatchObject({ ok: true })
      notes = parsed.data?.notes ?? []
    }
    await run('module', 'loans')
    await run('job', 'send-reminder', '--module', 'loans')
    await run('event', 'loan.created', '--module', 'loans')
    await run('error', 'LIMIT_REACHED', '--module', 'loans', '--status', '409')
    await run('error', 'LATE', '--module', 'loans')
    await run('guard', 'owns-loan')
    await run('socket', 'book-club')
    if (resource) await run('resource', 'books')
    return app
  }

  it('on an app with no database: type-checks, and its tests pass', async () => {
    const app = await everything(
      'gen-kinds-none',
      ['--database', 'none', '--auth', 'none', '--queue', 'none'],
      false,
    )
    const checked = await typecheck(app)
    expect(checked.text.trim()).toBe('')
    const tests = await exec(['bun', 'test'], app)
    expect(tests.text).toMatch(/\b7 pass/)
    expect(tests.code).toBe(0)
  }, 90_000)

  it('on the default app (Postgres, Better Auth): adds a resource, type-checks, and its tests pass', async () => {
    const app = await everything('gen-kinds-default', [], true)
    const schemaIndex = await read(app, 'src/database/schema.ts')
    // tables only: the module's API shapes stay out of the database schema
    expect(schemaIndex).toContain("export { books } from '../modules/books/books.schema'")
    // a plain module has no table yet; tmn db generate asks for its tables once it has some
    expect(schemaIndex).not.toContain('loans.schema')
    // writes start admin-only: nobody gets create or update by accident
    expect(await read(app, 'src/modules/books/books.routes.ts')).toContain(
      "access: { list: 'auth', view: 'auth', create: 'admin', update: 'admin', delete: 'admin' }",
    )
    expect(await read(app, 'src/app.ts')).toContain('.use(booksRoutes)')
    const checked = await typecheck(app)
    expect(checked.text.trim()).toBe('')
    if (databaseReachable) {
      const tests = await exec(['bun', 'test'], app, { DATABASE_URL })
      expect(tests.text).toMatch(/\b8 pass/)
      expect(tests.code).toBe(0)
    }
  }, 90_000)

  it('a resource also type-checks in an app with a database but no auth', async () => {
    const app = await everything('gen-kinds-noauth', ['--auth', 'none', '--queue', 'none'], true)
    // no logins in this app: nothing can be 'auth' or 'admin', and no test expects a 401
    expect(notes.join(' ')).toContain('every route is public (this app has no login)')
    expect(notes.join(' ')).not.toContain('need a login')
    expect(await read(app, 'src/modules/books/books.routes.ts')).toContain(
      "access: { list: 'public', view: 'public', create: 'public', update: 'public', delete: 'public' }",
    )
    const test = await read(app, 'src/modules/books/books.test.ts')
    expect(test).not.toContain('401')
    expect(test).toContain('toBe(400)')
    const checked = await typecheck(app)
    expect(checked.text.trim()).toBe('')
    // the validation test answers before the database, so it passes without one
    const tests = await exec(['bun', 'test', 'src/modules/books'], app, {
      DATABASE_URL,
    })
    expect(tests.text).toMatch(/\b1 pass/)
    expect(tests.code).toBe(0)
    // adding auth later says which resources are still open to everyone
    const added = JSON.parse(
      (await tmn(['add', 'jwt', '--yes', '--no-install', '--json'], { cwd: app })).out,
    )
    expect(added.data.notes.join(' ')).toContain('src/modules/books/books.routes.ts')
  }, 90_000)

  it('refuses a resource when the app has no database, writing nothing', async () => {
    const r = await gen('resource', 'books')
    const e = JSON.parse(r.out).error
    expect(e.code).toBe('NO_DATABASE')
    expect(existsSync(join(dir, 'src/modules/books'))).toBe(false)
  })
})
