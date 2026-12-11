import { createApp, cron, emit, event, job, on, queue, routes, t } from 'temenos'

export const reminded: string[] = []

// #region job
// loan.service.ts: a job is a name and a handler; the payload type comes from the handler
export const sendReminder = job(
  'send-reminder',
  async (p: { loanId: string }) => {
    reminded.push(p.loanId)
  },
  { retry: { attempts: 5, backoff: 'exponential', delay: '1m' } },
)
// #endregion job

// #region add
export const LoanCreated = event(
  'loan.created',
  t.Object({ loanId: t.String(), dueOn: t.String() }),
)

// start the job from a listener: it runs after the loan is committed
export const loanListeners = on(LoanCreated, async function scheduleReminder({ loanId, dueOn }) {
  await queue.add(sendReminder, { loanId }, { at: new Date(dueOn), key: `reminder:${loanId}` })
})

export const loanRoutes = routes('/loans')
  .post(
    '/',
    ({ body }) => {
      emit(LoanCreated, { loanId: body.loanId, dueOn: body.dueOn })
      return { loanId: body.loanId }
    },
    { body: t.Object({ loanId: t.String(), dueOn: t.String() }) },
  )
  // returning the book cancels the reminder
  .delete('/:loanId', async ({ params }) => {
    await queue.cancel(`reminder:${params.loanId}`)
    return { cancelled: true }
  })

export const app = createApp().use(sendReminder).use(loanListeners).use(loanRoutes)
// #endregion add

// #region cron
// loan.service.ts: runs every morning at 06:00 in India, once across all servers
export const fineSweeps: string[] = []

export const dailyFines = cron(
  'daily-fines',
  '0 6 * * *',
  async () => {
    fineSweeps.push('ran')
  },
  { timezone: 'Asia/Kolkata' },
)

export const finesApp = createApp().use(dailyFines)
// #endregion cron
