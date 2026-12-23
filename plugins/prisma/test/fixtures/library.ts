// A small library app on Prisma 7, written the way a user would: db.ts, services, routes.
// The Prisma client is generated from schema.prisma the first time the tests run.
import { join } from 'node:path'
import { SQL } from 'bun'
import { createApp, database, emit, event, on, routes, t, transaction } from 'temenos'
import { prisma } from '../../src'

const SERVER =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const DATABASE = 'temenos_prisma_test'
const here = import.meta.dir
export const URL = SERVER.replace(/\/[^/?]+(\?|$)/, `/${DATABASE}$1`)

/** The slice of the generated client the fixture uses (the generated types do not exist before the first run). */
interface Delegate<Row, Data> {
  create(args: { data: Data }): Promise<Row>
  deleteMany(args?: unknown): Promise<unknown>
  delete(args: { where: { id: number } }): Promise<Row>
  findUniqueOrThrow(args: { where: { id: number } }): Promise<Row>
  update(args: { where: { id: number }; data: Partial<Data> }): Promise<Row>
  findMany(args?: unknown): Promise<Row[]>
  updateMany(args: { where: Partial<Row>; data: Partial<Data> }): Promise<{ count: number }>
  count(): Promise<number>
}
export interface Member {
  id: number
  email: string
  name: string
}
export interface Loan {
  id: number
  memberId: number
  bookId: number
}
export interface Book {
  id: number
  title: string
  isbn: string
  available: boolean
}
export interface BookLoan {
  id: number
  memberId: string
  bookId: number
}
export interface TestClient {
  member: Delegate<Member, { email: string; name: string }>
  loan: Delegate<Loan, { memberId: number; bookId: number }>
  book: Delegate<Book, { title: string; isbn: string; available?: boolean }>
  bookLoan: Delegate<BookLoan, { memberId: string; bookId: number }>
  $transaction<T>(
    fn: (tx: never) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T>
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>
  $disconnect(): Promise<void>
}

const run = async (cmd: string[], env: Record<string, string>) => {
  const child = Bun.spawn(cmd, {
    cwd: here,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`${cmd.join(' ')} failed:\n${out}\n${err}`)
}

/** Is Postgres there? Creates the throwaway database, generates the client, creates the tables. */
async function prepare(): Promise<boolean> {
  const admin = new SQL(SERVER)
  try {
    await admin`select 1`
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`)
    await admin.unsafe(`create database ${DATABASE}`)
  } catch {
    await admin.close().catch(() => {})
    return false
  }
  await admin.close()
  const env = { PRISMA_TEST_URL: URL }
  const bin = join(here, '../../node_modules/prisma7/build/index.js')
  await run(['bun', '--bun', bin, 'generate', '--config', 'prisma7.config.ts'], env)
  await run(['bun', '--bun', bin, 'db', 'push', '--config', 'prisma7.config.ts'], env)
  return true
}

export const reachable = await prepare()

/** The raw methods, as the stores take them. */
export const raw = (tx?: unknown) => (tx as TestClient | undefined) ?? client

export let client = undefined as unknown as TestClient
export let db = undefined as unknown as TestClient
if (reachable) {
  const { PrismaClient } = (await import(join(here, 'generated/client.ts'))) as {
    PrismaClient: new (options: { adapter: unknown }) => TestClient
  }
  const { PrismaPg } = await import('@prisma/adapter-pg')
  client = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) })
  db = database(client)
}

export const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

export const memberRoutes = routes('/members').post(
  '/',
  async ({ body }) => (await db.member.create({ data: body })) as unknown as { id: number },
  { body: t.Object({ email: t.String(), name: t.String() }), public: true },
)

export const loanRoutes = routes('/loans')
  .post(
    '/',
    ({ body }) =>
      transaction(async () => {
        const loan = await db.loan.create({ data: body })
        emit(LoanCreated, { loanId: String(loan.id) })
        return loan
      }),
    { body: t.Object({ memberId: t.Number(), bookId: t.Number() }), public: true },
  )
  .delete(
    '/members/:id',
    async ({ params }) =>
      (await db.member.delete({ where: { id: Number(params.id) } })) as unknown as { id: number },
    {
      public: true,
    },
  )

export const resetTables = async () => {
  await client.$executeRawUnsafe(
    'truncate loans, members, books, book_loans, outbox_events, files, audit_log restart identity cascade',
  )
}

export const app = () =>
  createApp()
    .use(prisma(db, { outbox: 'outbox_events', files: 'files', audit: 'audit_log' }))
    .use(on(LoanCreated, () => {}))
    .use(memberRoutes)
    .use(loanRoutes)
