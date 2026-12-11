import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, reminded, sendReminder } from './jobs'

it('the jobs guide behaves as written: the listener queues the reminder, cancel removes it', async () => {
  reminded.length = 0
  const t = testApp(app)
  const due = '2026-12-25T00:00:00.000Z'
  await t.as('member-1').loans.post({ loanId: 'l1', dueOn: due })
  await t.as('member-1').loans.post({ loanId: 'l2', dueOn: due })
  await t.events.flush()
  expect(t.queue.scheduled(sendReminder).map((j) => j.options?.key)).toEqual([
    'reminder:l1',
    'reminder:l2',
  ])
  expect(t.queue.scheduled(sendReminder)[0]?.options?.retry).toEqual({
    attempts: 5,
    backoff: 'exponential',
    delay: 60,
  })

  await t.as('member-1').loans({ loanId: 'l2' }).delete()
  expect(t.queue.scheduled(sendReminder).map((j) => j.options?.key)).toEqual(['reminder:l1'])

  await t.queue.run(sendReminder)
  expect(reminded).toEqual(['l1'])
  await t.stop()
})

it('the cron in the guide is declared and can be run on demand in tests', async () => {
  const { finesApp, fineSweeps, dailyFines } = await import('./jobs')
  const t = testApp(finesApp)
  await finesApp.handle(new Request('http://localhost/none'))
  expect(t.queue.cron).toEqual([
    { job: 'daily-fines', cron: '0 6 * * *', timezone: 'Asia/Kolkata' },
  ])
  await t.queue.run(dailyFines.cronName)
  expect(fineSweeps).toEqual(['ran'])
  await t.stop()
})
