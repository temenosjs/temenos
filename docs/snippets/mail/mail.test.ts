import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './mail'

it('the mail guide behaves as written: one mail sent, one queued and sent by the worker', async () => {
  const t = testApp(app)
  const res = await t
    .as('member-1')
    .reminders.post({ email: 'asha@example.com', title: 'Emma', dueOn: '25 Dec' })
  expect(res.status).toBe(201)
  expect(t.mail.sent).toHaveLength(1)
  expect(t.mail.sent[0]).toMatchObject({
    to: 'asha@example.com',
    subject: '"Emma" is due on 25 Dec',
    template: 'due-soon',
  })
  expect(t.mail.sent[0]?.html).toContain('<strong>Emma</strong>')
  expect(t.queue.scheduled('mail-send')).toHaveLength(1)
  await t.queue.run('mail-send')
  expect(t.mail.sent).toHaveLength(2)
  await t.stop()
})
