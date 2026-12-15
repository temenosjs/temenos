// M0 spike: saga persistence, compensation, timeout and resume after a crash (SIGKILL).
// Run: bun src/scenarios.ts   (Postgres from the repo compose, database spike_broker)
import { type Ctx, effect, migrate, runner, type SagaDef, sql } from './saga'

// only the child process hangs (and gets killed); a resuming process runs the step normally
const slow = (input: Record<string, unknown>, name: string) =>
  input.slowAt === name && process.argv[2] === 'child' ? Bun.sleep(30_000) : Promise.resolve()
const fail = (input: Record<string, unknown>, name: string) => {
  if (input.failAt === name) throw new Error(`${name} failed`)
}
/** counts every call (no de-duplication), to show at-least-once runs */
const ran = (ctx: Ctx, phase: string) =>
  sql`insert into saga_runs (saga_id, what) values (${ctx.sagaId}, ${`${ctx.step}:${phase}`})`

const steps = (withWait: boolean): SagaDef['steps'] => [
  {
    name: 'check-member',
    run: async (input, ctx) => {
      await ran(ctx, 'run')
      await effect(ctx, 'member checked')
      return { canBorrow: true, memberId: input.memberId }
    },
  },
  {
    name: 'reserve-copy',
    run: async (input, ctx) => {
      await ran(ctx, 'run')
      await effect(ctx, 'copy reserved')
      fail(input, 'reserve-copy')
      return { copy: 'c-7' }
    },
    undo: async (input, _r, ctx) => {
      await ran(ctx, 'undo')
      await effect(ctx, 'copy released')
      await slow(input, 'undo-reserve-copy')
    },
    ...(withWait ? { waitFor: 'CopyReserved' } : {}),
  },
  {
    name: 'create-loan',
    run: async (input, ctx) => {
      await ran(ctx, 'run')
      fail(input, 'create-loan')
      await effect(ctx, 'loan created')
      await slow(input, 'create-loan') // the side effect happened; the process dies before the saga row is saved
      return { loanId: 'l-1' }
    },
    undo: async (_i, _r, ctx) => {
      await ran(ctx, 'undo')
      await effect(ctx, 'loan cancelled')
    },
  },
]
const defs: SagaDef[] = [
  { name: 'borrow-book', steps: steps(true), timeoutMs: 1000 },
  { name: 'borrow-now', steps: steps(false), timeoutMs: 60_000 },
]

// child process: start one saga and get killed mid-way
if (process.argv[2] === 'child') {
  const r = runner(defs, `child-${process.pid}`)
  const id = await r.start('borrow-now', JSON.parse(process.argv[3] ?? '{}'))
  console.log(id)
  await Bun.sleep(60_000)
  process.exit(0)
}

let failed = 0
const check = (name: string, pass: boolean, detail: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`)
}
const statusOf = async (id: string) =>
  (await sql`select status from sagas where id = ${id}`)[0]?.status as string
const effectsOf = async (id: string) =>
  (await sql`select what from saga_effects where saga_id = ${id} order by seq`).map(
    (r) => r.what as string,
  )
const runsOf = async (id: string) =>
  (await sql`select what from saga_runs where saga_id = ${id} order by id`).map(
    (r) => r.what as string,
  )
const until = async (cond: () => Promise<boolean>, ms = 10_000) => {
  const t = Date.now()
  while (!(await cond()) && Date.now() - t < ms) await Bun.sleep(25)
}

await migrate()
await sql.unsafe(
  'drop table if exists saga_runs; create table saga_runs (id bigserial primary key, saga_id uuid, what text)',
)
const main = runner(defs, 'main')

// A. Happy path with a wait for an event.
{
  const id = await main.start('borrow-book', { memberId: 'm-1', bookId: 'b-1' })
  await until(async () => (await statusOf(id)) === 'waiting')
  const waited = await statusOf(id)
  await main.deliver(id, 'CopyReserved', { copy: 'c-7' })
  await main.deliver(id, 'CopyReserved', { copy: 'c-7' }) // duplicate delivery: ignored
  await until(async () => (await statusOf(id)) === 'done')
  check(
    'happy path: waits for the event, then finishes',
    waited === 'waiting' && (await statusOf(id)) === 'done',
    {
      effects: await effectsOf(id),
      runs: await runsOf(id),
    },
  )
}

// B. A step fails: the earlier steps are undone in reverse order.
{
  const id = await main.start('borrow-now', {
    memberId: 'm-1',
    bookId: 'b-1',
    failAt: 'create-loan',
  })
  await until(async () => (await statusOf(id)) === 'compensated')
  const fx = await effectsOf(id)
  check(
    'failure: compensates in reverse order',
    (await statusOf(id)) === 'compensated' &&
      fx.join() === 'member checked,copy reserved,copy released',
    { effects: fx },
  )
}

// C. Timeout while waiting for an event: the sweeper compensates.
{
  const id = await main.start('borrow-book', { memberId: 'm-1', bookId: 'b-1' })
  await until(async () => (await statusOf(id)) === 'waiting')
  await Bun.sleep(1100)
  await main.sweep()
  await until(async () => (await statusOf(id)) === 'compensated')
  const fx = await effectsOf(id)
  await main.deliver(id, 'CopyReserved', { copy: 'c-7' }) // too late: ignored
  check(
    'timeout: waiting saga compensated, late event ignored',
    (await statusOf(id)) === 'compensated' && fx.at(-1) === 'copy released',
    { effects: fx },
  )
}

// D. The process dies (SIGKILL) inside a step, after its side effect: another process resumes it,
//    the step runs again (at least once) but the side effect happens once (idempotency key).
{
  const child = Bun.spawn(
    [
      'bun',
      import.meta.path,
      'child',
      JSON.stringify({ memberId: 'm-1', bookId: 'b-1', slowAt: 'create-loan' }),
    ],
    { stdout: 'pipe' },
  )
  const reader = child.stdout.getReader()
  const id = new TextDecoder().decode((await reader.read()).value).trim()
  await until(async () => (await effectsOf(id)).includes('loan created'))
  child.kill('SIGKILL')
  await child.exited
  const before = await statusOf(id)
  const t0 = Date.now()
  // a restarted service sweeps on start (and periodically); the dead process's lease must expire first
  await until(async () => {
    await main.sweep()
    return (await statusOf(id)) === 'done'
  })
  const fx = await effectsOf(id)
  const runs = await runsOf(id)
  check(
    'crash mid-step: resumed by another process, side effect once',
    before === 'running' &&
      (await statusOf(id)) === 'done' &&
      fx.filter((x) => x === 'loan created').length === 1,
    {
      effects: fx,
      runs,
      resumedAfterMs: Date.now() - t0,
    },
  )
}

// E. The process dies during compensation: another process finishes undoing.
{
  const child = Bun.spawn(
    [
      'bun',
      import.meta.path,
      'child',
      JSON.stringify({
        memberId: 'm-1',
        bookId: 'b-1',
        failAt: 'create-loan',
        slowAt: 'undo-reserve-copy',
      }),
    ],
    { stdout: 'pipe' },
  )
  const reader = child.stdout.getReader()
  const id = new TextDecoder().decode((await reader.read()).value).trim()
  await until(async () => (await effectsOf(id)).includes('copy released'))
  child.kill('SIGKILL')
  await child.exited
  const before = await statusOf(id)
  await until(async () => {
    await main.sweep()
    return (await statusOf(id)) === 'compensated'
  })
  const fx = await effectsOf(id)
  check(
    'crash during compensation: finished by another process, undo effect once',
    before === 'compensating' &&
      (await statusOf(id)) === 'compensated' &&
      fx.filter((x) => x === 'copy released').length === 1,
    {
      effects: fx,
      runs: await runsOf(id),
    },
  )
}

// F. Two processes sweep at the same time: the lease lets only one drive a saga.
{
  const id = await main.start('borrow-now', { memberId: 'm-1', bookId: 'b-1' })
  await until(async () => (await statusOf(id)) === 'done')
  const ids = await Promise.all(
    Array.from({ length: 20 }, () =>
      sql`insert into sagas (name, status, input, deadline) values ('borrow-now', 'running', ${sql.json({ memberId: 'm-2' })}, now() + interval '1 minute') returning id`.then(
        (r) => r[0]?.id as string,
      ),
    ),
  )
  const a = runner(defs, 'a')
  const b = runner(defs, 'b')
  await Promise.all([a.sweep(), b.sweep()])
  await until(
    async () =>
      (
        await sql`select count(*)::int as n from sagas where id in ${sql(ids)} and status = 'done'`
      )[0]?.n === 20,
  )
  const [dup] =
    await sql`select count(*)::int as n from saga_runs where saga_id in ${sql(ids)} group by saga_id, what having count(*) > 1`
  check('two sweepers: every saga driven once (no step run twice)', !dup, {
    sagas: ids.length,
    duplicateRuns: dup?.n ?? 0,
  })
}

console.log(`${failed} failed`)
await sql.end()
process.exit(failed ? 1 : 0)
