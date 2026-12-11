import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './sms'

it('the sms guide behaves as written: the number is normalised, the text is queued then sent', async () => {
  const t = testApp(app)
  const res = await t
    .as('member-1')
    .reminders.post({ phone: '98765 43210', title: 'Emma', dueOn: '25 Dec' })
  expect(res.status).toBe(201)
  expect(t.sms.sent).toHaveLength(0)
  await t.queue.run('sms-send')
  expect(t.sms.sent).toEqual([
    {
      to: '+919876543210',
      template: 'due-reminder',
      variables: { title: 'Emma', dueOn: '25 Dec' },
    },
  ])
  await t.stop()
})
