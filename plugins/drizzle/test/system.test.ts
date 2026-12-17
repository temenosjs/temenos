// MICROSERVICES §18 M6 exit: a fixture system tested end to end in one process, each service on a
// database of its own (SQLite) with an outbox, an inbox and a saga table; fault tests pass.
import { Database as BunSqlite } from 'bun:sqlite'
import { afterEach, expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { createApp, database, defineSaga, emit, event, on, t, transaction } from 'temenos'
import { runSaga, testSystem } from 'temenos/testing'
import { drizzle, inboxTable, outboxTable, sagaTable } from '../src/sqlite'

const LoanOpened = event(
  'drizzle-system.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String() }),
  { version: 1 },
)

const DDL = [
  `create table outbox (id text primary key, name text not null, payload text not null, request_id text, user_id text,
    created_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), attempts integer not null default 0,
    next_attempt_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), locked_until integer,
    delivered_at integer, failed_at integer, last_error text, done text not null default '[]')`,
  `create table inbox (consumer text not null, id text not null,
    handled_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), primary key (consumer, id))`,
  `create table saga_runs (id text primary key, name text not null, status text not null,
    version integer not null, wake_at integer, data text not null, created_at integer not null,
    updated_at integer not null)`,
  'create table rows (id text primary key)',
]

/** A service's own database, with the system tables. */
function serviceDb() {
  const raw = sqliteClient(new BunSqlite(':memory:'))
  for (const statement of DDL) raw.run(sql.raw(statement))
  const db = database(raw)
  return {
    db,
    plugin: drizzle(db as never, {
      outbox: outboxTable('outbox'),
      inbox: inboxTable('inbox'),
      sagas: sagaTable('saga_runs'),
    }),
    rows: () => raw.all<{ id: string }>(sql`select id from rows order by id`).map((r) => r.id),
    insert: (id: string) => raw.run(sql`insert into rows (id) values (${id})`),
    remove: (id: string) => raw.run(sql`delete from rows where id = ${id}`),
  }
}

const notices: string[] = []
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  notices.length = 0
})

function fixture() {
  const loansDb = serviceDb()
  const notificationsDb = serviceDb()
  const OpenSaga = defineSaga('drizzle-system.open', { input: t.Object({ loanId: t.String() }) })
    .step('write-loan', {
      run: async ({ loanId }) => loansDb.insert(loanId),
      undo: async ({ loanId }) => loansDb.remove(loanId),
    })
    .step('announce', {
      run: async ({ loanId }) => emit(LoanOpened, { loanId, memberId: 'saga' }),
    })
  const loans = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
    .use(loansDb.plugin)
    .use(OpenSaga)
    .post(
      '/loans',
      async ({ body }) => {
        await transaction(async () => {
          loansDb.insert(body.loanId)
          emit(LoanOpened, { loanId: body.loanId, memberId: body.memberId })
        })
        return { ok: true }
      },
      { body: t.Object({ loanId: t.String(), memberId: t.String() }) },
    )
  const notifications = createApp({
    service: { name: 'notifications' },
    logger: { level: 'silent' },
  })
    .use(notificationsDb.plugin)
    .use(
      on(LoanOpened, async function noticeOfLoan({ loanId, memberId }) {
        notices.push(`${memberId}:${loanId}`)
      }),
    )
  return { loans, notifications, loansDb, OpenSaga }
}

async function start() {
  const f = fixture()
  const system = testSystem({ loans: f.loans, notifications: f.notifications })
  stops.push(() => system.stop())
  await system.ready()
  return { ...f, system }
}

const eventually = async (check: () => boolean, settle: () => Promise<void>) => {
  for (let i = 0; i < 200 && !check(); i++) {
    await settle()
    await Bun.sleep(10)
  }
}

it('delivers an event from one service to another through the outbox, broker and inbox', async () => {
  const { system } = await start()
  const res = await system.loans.client.loans.post({ loanId: 'l-1', memberId: 'm1' })
  expect(res.status).toBe(201)
  await system.settle()
  expect(notices).toEqual(['m1:l-1'])
})

it('the broker down: the outbox keeps the message and sends it once the broker is back', async () => {
  const { system } = await start()
  system.faults.brokerDown()
  await system.loans.client.loans.post({ loanId: 'l-2', memberId: 'm2' })
  await system.settle()
  expect(notices).toEqual([])
  system.faults.heal()
  await eventually(() => notices.length > 0, system.settle)
  expect(notices).toEqual(['m2:l-2'])
})

it('duplicate and out-of-order delivery: the inbox runs each listener once per message', async () => {
  const { system } = await start()
  await system.faults.outOfOrder(async () => {
    await system.loans.client.loans.post({ loanId: 'l-3', memberId: 'm3' })
    await system.loans.client.loans.post({ loanId: 'l-4', memberId: 'm4' })
    await system.loans.events.flush()
  })
  await system.faults.duplicate()
  expect(notices).toEqual(['m4:l-4', 'm3:l-3'])
})

it('runs a saga on the database and undoes it when a step fails', async () => {
  const { system, OpenSaga, loansDb } = await start()
  const done = await runSaga(system.loans, OpenSaga, { loanId: 'l-5' }, { settle: system.settle })
  expect(done.status).toBe('done')
  await system.settle()
  expect(notices).toEqual(['saga:l-5'])
  const undone = await runSaga(
    system.loans,
    OpenSaga,
    { loanId: 'l-6' },
    { faults: { announce: 'error' } },
  )
  expect(undone.status).toBe('compensated')
  expect(loansDb.rows()).toEqual(['l-5'])
})
