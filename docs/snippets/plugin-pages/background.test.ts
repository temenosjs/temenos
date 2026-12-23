import { expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { testApp } from 'temenos/testing'
import { keyedLoanRoutes, sendReminder, sent, sweeps } from './modules/loans/loans.jobs'
import { load } from './test-env'

const { app, app: bullmqApp } = await load(() => import('./bullmq'))
const { api, worker } = await load(() => import('./bullmq-worker'))
const { app: pgBossApp } = await load(() => import('./pg-boss'))
const { app: rabbitmqApp } = await load(() => import('./rabbitmq'))
const { app: sqsApp } = await load(() => import('./sqs'))

// #region test
it('reminds the member a week later', async () => {
  const t = testApp(app) // jobs are recorded, not run: no queue server needed
  await t.as('asha').loans.post({ loanId: 'loan-1' })

  expect(t.queue.scheduled(sendReminder)).toHaveLength(1)
  await t.queue.run(sendReminder) // run them now
  await t.stop()
})
// #endregion test

it('every queue page behaves as written', async () => {
  for (const each of [bullmqApp, pgBossApp, sqsApp, rabbitmqApp]) {
    sent.length = 0
    sweeps.length = 0
    const t = testApp(each)
    expect((await t.as('asha').loans.post({ loanId: 'l-7' })).status).toBe(201)
    await t.queue.run(sendReminder)
    await t.queue.run('daily-fines')
    expect([sent, sweeps]).toEqual([['l-7'], ['ran']])
    await t.stop()
  }
})

it('a key takes the job back', async () => {
  const t = testApp(createApp().use(sendReminder).use(keyedLoanRoutes))
  const asha = t.as('asha')
  await asha['keyed-loans'].post({ loanId: 'l-8' })
  expect(t.queue.scheduled(sendReminder)).toHaveLength(1)
  await asha['keyed-loans']({ loanId: 'l-8' }).return.post()
  expect(t.queue.scheduled(sendReminder)).toHaveLength(0)
  await t.stop()
})

it('the worker has the same job as the API', async () => {
  sent.length = 0
  const t = testApp(api)
  await t.as('asha').loans.post({ loanId: 'l-9' })
  expect(t.queue.scheduled(sendReminder)).toHaveLength(1)
  await t.stop()
  const w = testApp(worker)
  await w.ready()
  await w.stop()
})
