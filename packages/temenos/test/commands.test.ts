// MICROSERVICES §18 M3: commands (send/handle, one owner) and dual-version publishing (alsoAs).
import { afterEach, describe, expect, it } from 'bun:test'
import { Broker, command, createApp, definePlugin, emit, event, handle, on, send, t } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { memoryBroker, testApp } from '../src/testing'

// packages/contracts of a library system
const ChargeLateFine = command(
  'billing.charge-late-fine',
  t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
  { owner: 'billing', version: 1 },
)
const LoanOpenedV1 = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String() }),
  { version: 1 },
)
// v2 renames memberId to borrowerId and adds the due date: breaking, so v1 is published too
const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), borrowerId: t.String(), dueAt: t.String() }),
  {
    version: 2,
    alsoAs: {
      event: LoanOpenedV1,
      map: ({ loanId, borrowerId }) => ({ loanId, memberId: borrowerId }),
    },
  },
)

const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

const post = (app: { handle(r: Request): Promise<Response> }, path: string) =>
  app.handle(new Request(`http://localhost${path}`, { method: 'POST' }))

function start<A extends Parameters<typeof testApp>[0]>(
  app: A,
  broker?: ReturnType<typeof memoryBroker>,
) {
  const test = testApp(app, broker ? { overrides: [[Broker, broker]] } : {})
  stops.push(() => test.stop())
  return test
}

describe('command()', () => {
  it('declares a command with its owner and version', () => {
    expect(ChargeLateFine).toMatchObject({
      name: 'billing.charge-late-fine',
      kind: 'command',
      owner: 'billing',
      version: 1,
    })
  })

  it('refuses a command without an owner service or a version', () => {
    const schema = t.Object({ loanId: t.String() })
    expect(() => command('billing.x', schema, { owner: 'Billing', version: 1 })).toThrow(
      TemenosConfigError,
    )
    expect(() => command('billing.x', schema, { owner: 'billing' } as never)).toThrow(
      /needs a version/,
    )
  })

  it('refuses an event in send and handle', () => {
    expect(() => handle(LoanOpenedV1 as never, () => undefined)).toThrow(/handle takes a command/)
  })
})

describe('commands between services', () => {
  function loans() {
    return createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).post(
      '/late',
      () => {
        send(ChargeLateFine, { memberId: 'm-1', loanId: 'l-1', amount: 50 })
        return 'ok'
      },
    )
  }
  function billing(seen: unknown[], name = 'billing') {
    return createApp({ service: { name }, logger: { level: 'silent' } })
      .use(
        handle(ChargeLateFine, async function chargeLateFine(cmd) {
          seen.push(cmd)
        }),
      )
      .get('/', () => 'ok')
  }

  it('sends a command to its owner over the broker, on topic <name>.v<version>', async () => {
    const broker = memoryBroker()
    const seen: unknown[] = []
    const b = start(billing(seen), broker)
    await b.ready()
    const app = loans()
    const l = start(app, broker)
    await l.ready()
    await post(app, '/late')
    await l.events.flush()
    await broker.settle()
    await b.events.flush()
    expect(broker.published('billing.charge-late-fine.v1')).toHaveLength(1)
    expect(seen).toEqual([{ memberId: 'm-1', loanId: 'l-1', amount: 50 }])
  })

  it('refuses to start a handler outside the owner service', async () => {
    const broker = memoryBroker()
    const brokerPlugin = definePlugin({
      name: 'test-broker',
      provides: Broker,
      setup: ({ provide }) => provide(Broker, broker),
    })
    const app = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
      .use(brokerPlugin())
      .use(handle(ChargeLateFine, async function chargeLateFine() {}))
    stops.push(async () => void (await app.stop()))
    expect(() => app.listen(0)).toThrow(/belongs to 'billing'/)
  })

  it('refuses to start with two handlers of one command', async () => {
    const app = createApp({ service: { name: 'billing' }, logger: { level: 'silent' } })
      .use(handle(ChargeLateFine, async function first() {}))
      .use(handle(ChargeLateFine, async function second() {}))
    stops.push(async () => void (await app.stop()))
    expect(() => app.listen(0)).toThrow(/exactly one handler/)
  })

  it('runs the handler in-process when there is no broker (a monolith)', async () => {
    const seen: unknown[] = []
    const app = billing(seen).post('/late', () => {
      send(ChargeLateFine, { memberId: 'm-2', loanId: 'l-2', amount: 20 })
      return 'ok'
    })
    const test = start(app)
    await test.ready()
    await post(app, '/late')
    await test.events.flush()
    expect(seen).toEqual([{ memberId: 'm-2', loanId: 'l-2', amount: 20 }])
  })
})

describe('v1 → v2 migration (alsoAs)', () => {
  it('refuses alsoAs that is not an earlier version of the same event', () => {
    const schema = t.Object({ loanId: t.String() })
    const Other = event('loans.other', schema, { version: 1 })
    expect(() =>
      event('loans.loan-opened', schema, { version: 2, alsoAs: { event: Other, map: (p) => p } }),
    ).toThrow(/earlier version of the same event/)
    expect(() =>
      event('loans.loan-opened', schema, {
        version: 1,
        alsoAs: { event: LoanOpenedV1, map: () => ({ loanId: 'x', memberId: 'y' }) },
      }),
    ).toThrow(/earlier version/)
    expect(() =>
      event('loans.loan-opened', schema, {
        alsoAs: { event: LoanOpenedV1, map: () => ({ loanId: 'x', memberId: 'y' }) },
      }),
    ).toThrow(/needs a version/)
  })

  it('publishes both versions: a service still on v1 and one on v2 each get theirs', async () => {
    const broker = memoryBroker()
    const oldSeen: unknown[] = []
    const newSeen: unknown[] = []
    // notifications has not moved yet: it listens to v1
    const notifications = createApp({
      service: { name: 'notifications' },
      logger: { level: 'silent' },
    })
      .use(
        on(LoanOpenedV1, async function notifyMember(p) {
          oldSeen.push(p)
        }),
      )
      .get('/', () => 'ok')
    // reports already moved to v2
    const reports = createApp({ service: { name: 'reports' }, logger: { level: 'silent' } })
      .use(
        on(LoanOpened, async function countLoan(p) {
          newSeen.push(p)
        }),
      )
      .get('/', () => 'ok')
    const loansApp = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).post(
      '/loans',
      () => {
        emit(LoanOpened, { loanId: 'l-1', borrowerId: 'm-1', dueAt: '2026-12-31' })
        return 'ok'
      },
    )
    const n = start(notifications, broker)
    const r = start(reports, broker)
    const l = start(loansApp, broker)
    await Promise.all([n.ready(), r.ready(), l.ready()])
    await post(loansApp, '/loans')
    for (let i = 0; i < 3; i++) {
      await l.events.flush()
      await broker.settle()
      await n.events.flush()
      await r.events.flush()
    }
    expect(
      broker
        .published()
        .map((m) => m.topic)
        .sort(),
    ).toEqual(['loans.loan-opened.v1', 'loans.loan-opened.v2'])
    expect(oldSeen).toEqual([{ loanId: 'l-1', memberId: 'm-1' }])
    expect(newSeen).toEqual([{ loanId: 'l-1', borrowerId: 'm-1', dueAt: '2026-12-31' }])
  })

  it('keeps v1 and v2 listeners apart in one app without a broker', async () => {
    const seen: string[] = []
    const app = createApp({ logger: { level: 'silent' } })
      .use(
        on(LoanOpenedV1, async function v1(p) {
          seen.push(`v1:${p.memberId}`)
        }),
      )
      .use(
        on(LoanOpened, async function v2(p) {
          seen.push(`v2:${p.borrowerId}`)
        }),
      )
      .post('/loans', () => {
        emit(LoanOpened, { loanId: 'l-1', borrowerId: 'm-9', dueAt: '2026-12-31' })
        return 'ok'
      })
    const test = start(app)
    await test.ready()
    await post(app, '/loans')
    await test.events.flush()
    expect(seen.sort()).toEqual(['v1:m-9', 'v2:m-9'])
  })

  it('refuses at emit when map makes data the earlier version does not accept', async () => {
    const Bad = event('loans.loan-opened', t.Object({ loanId: t.String() }), {
      version: 3,
      alsoAs: { event: LoanOpenedV1, map: (p) => ({ loanId: p.loanId }) as never },
    })
    const app = createApp({ logger: { level: 'silent' } }).post('/x', () => {
      emit(Bad, { loanId: 'l-1' })
      return 'ok'
    })
    start(app)
    const response = await post(app, '/x')
    expect(response.status).toBe(500)
  })
})
