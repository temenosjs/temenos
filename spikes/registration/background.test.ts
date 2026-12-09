import { expect, it } from 'bun:test'
import { Elysia, t } from 'elysia'
import { event, job, on, registryOf, routesWithOptions, runJob } from './background'

const calls: string[] = []
const sendReminder = job('send-reminder', (p: { loanId: string }) =>
  calls.push(`reminder:${p.loanId}`),
)
const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))
const onLoanCreated = on(LoanCreated, function onLoanCreated(p) {
  calls.push(`created:${p.loanId}`)
})

const start = async (app: Elysia<any, any, any, any, any, any, any>) => {
  app.listen(0)
  await Bun.sleep(10)
  return app
}

it('service-file style: .use() inside a module registers on the ROOT app at start', async () => {
  const loanRoutes = new Elysia({ prefix: '/loans' })
    .use(sendReminder)
    .use(onLoanCreated)
    .get('/', () => 1)
  const app = await start(new Elysia().use(loanRoutes))
  const reg = registryOf(app)
  expect([...reg.jobs.keys()]).toEqual(['send-reminder'])
  expect(reg.listeners.map((l) => l.event)).toEqual(['loan.created'])
  await runJob(app, sendReminder, { loanId: 'L1' })
  expect(calls).toContain('reminder:L1')
  app.stop()
})

it('module-option style works through the same mechanism', async () => {
  const app = await start(
    new Elysia().use(routesWithOptions('/x', { jobs: [sendReminder], listeners: [onLoanCreated] })),
  )
  expect([...registryOf(app).jobs.keys()]).toEqual(['send-reminder'])
  app.stop()
})

it('two apps in one process do not share registrations', async () => {
  const a = await start(new Elysia().use(sendReminder))
  const b = await start(new Elysia())
  expect(registryOf(a).jobs.size).toBe(1)
  expect(registryOf(b).jobs.size).toBe(0)
  expect(() => runJob(b, sendReminder, { loanId: 'x' })).toThrow('not registered')
  a.stop()
  b.stop()
})

it('the same job used from two modules registers once', async () => {
  const m1 = new Elysia({ prefix: '/a' }).use(sendReminder)
  const m2 = new Elysia({ prefix: '/b' }).use(sendReminder)
  const app = await start(new Elysia().use(m1).use(m2))
  expect(registryOf(app).jobs.size).toBe(1)
  app.stop()
})

it('two different handlers under one job name fail at startup with a clear error', async () => {
  const other = job('send-reminder', () => 'different')
  const app = new Elysia().use(sendReminder).use(other)
  let message = ''
  try {
    app.listen(0)
  } catch (e) {
    message = (e as Error).message
  }
  expect(message).toContain('Job "send-reminder" is registered twice')
  await app.stop()
})
