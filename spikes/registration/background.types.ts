import { treaty } from '@elysiajs/eden'
import { Elysia, t } from 'elysia'
import { event, job, on, runJob } from './background'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const sendReminder = job('send-reminder', (p: { loanId: string }) => p.loanId)
const LoanCreated = event('loan.created', t.Object({ loanId: t.String(), days: t.Number() }))
const listener = on(LoanCreated, (p) => {
  ok<Eq<typeof p, { loanId: string; days: number }>>()
  // @ts-expect-error unknown field
  p.nope
})

// job payload is typed from the handler, wrong payloads are compile errors
runJob(new Elysia(), sendReminder, { loanId: 'x' })
// @ts-expect-error loanId must be a string
runJob(new Elysia(), sendReminder, { loanId: 1 })

// .use(job / listener) does not disturb the module's Eden types
const loanRoutes = new Elysia({ prefix: '/loans' })
  .use(sendReminder)
  .use(listener)
  .get('/', () => [{ id: 1 }], { response: t.Array(t.Object({ id: t.Number() })) })
const root = new Elysia().use(loanRoutes)
const api = treaty<typeof root>('localhost')
async function check() {
  const r = await api.loans.get()
  ok<Eq<IsAny<typeof r.data>, false>>()
  ok<Eq<typeof r.data, { id: number }[] | null>>()
}
void check
