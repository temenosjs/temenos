import { cron, job, queue, routes, t } from 'temenos'

export const sent: string[] = []
export const sweeps: string[] = []

// #region job
// src/modules/loans/loans.jobs.ts
export const sendReminder = job(
  'send-reminder',
  async ({ loanId }: { loanId: string }) => {
    sent.push(loanId) // load the loan and send the mail here
  },
  { retry: { attempts: 5, backoff: 'exponential', delay: '1m' } },
)
// #endregion job

// #region cron
export const dailyFines = cron(
  'daily-fines',
  '0 6 * * *', // every morning at 06:00
  async () => {
    sweeps.push('ran') // charge the overdue loans here
  },
  { timezone: 'Asia/Kolkata' },
)
// #endregion cron

// #region add
export const loanRoutes = routes('/loans').post(
  '/',
  async ({ body }) => {
    await queue.add(sendReminder, { loanId: body.loanId }, { delay: '7d' })
    return { loanId: body.loanId }
  },
  { body: t.Object({ loanId: t.String() }) },
)
// #endregion add

// #region key
export const keyedLoanRoutes = routes('/keyed-loans')
  .post(
    '/',
    async ({ body }) => {
      const key = `reminder:${body.loanId}` // names the job, so it can be taken back
      await queue.add(sendReminder, { loanId: body.loanId }, { delay: '7d', key })
      return { loanId: body.loanId }
    },
    { body: t.Object({ loanId: t.String() }) },
  )
  .post('/:loanId/return', async ({ params }) => {
    await queue.cancel(`reminder:${params.loanId}`) // the book is back: no reminder
    return { returned: true }
  })
// #endregion key
