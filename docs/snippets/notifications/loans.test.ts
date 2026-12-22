import { afterEach, expect, it } from 'bun:test'
import { notify, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import { announce, app, chargeFine, NewSignIn } from './loans'

let t = testApp(app)
afterEach(async () => {
  await t.stop()
  t = testApp(app)
})

// #region test
it('reminds the member in the app, by email and on their phone', async () => {
  await t.as('asha').notifications.devices.post({ token: 'phone-1', platform: 'ios' })

  await t.as('desk-1').loans({ id: 'loan-1' }).remind.post()
  await t.queue.run('notification-send') // emails, texts and pushes go out in a job

  expect(t.mail.sent[0]?.subject).toBe('"Dune" is due soon')
  expect(t.push.sent[0]?.message.body).toBe('Please return it by 5 Jan.')
  expect(t.sms.sent).toHaveLength(0) // `optIn`: Asha has not turned texts on

  const mine = await t.as('asha').notifications.get({ query: {} })
  expect(mine.data?.meta.unread).toBe(1)
})

it('respects a setting', async () => {
  const setting = { category: 'reminders', channel: 'email', enabled: false } as const
  await t.as('asha').notifications.preferences.put(setting)

  await t.as('desk-1').loans({ id: 'loan-1' }).remind.post()
  expect(t.queue.scheduled('notification-send')).toHaveLength(0) // no email to send
})
// #endregion test

it('the cron reminds once per loan, however often it runs', async () => {
  await t.ready()
  await t.queue.run('due-reminders')
  await t.queue.run('due-reminders')
  const asha = await t.as('asha').notifications.get({ query: {} })
  expect(asha.data?.data.map((n) => n.title)).toEqual(['"Dune" is due soon'])
  expect((await t.as('ravi').notifications.get({ query: {} })).data?.data).toEqual([])
})

it('email and push can say it their own way, with the person’s name', async () => {
  await t.as('asha').notifications.devices.post({ token: 'phone-1', platform: 'android' })
  await chargeFine()
  await t.queue.run('notification-send')
  expect(t.mail.sent[0]).toMatchObject({
    subject: 'Your library fine: ₹20',
    text: 'Dear Asha, you can pay ₹20 in the app.',
  })
  expect(t.push.sent[0]?.message).toMatchObject({
    title: 'You have a fine of ₹20',
    body: 'Tap to pay it now.',
    tag: 'fine:fine-1',
  })
})

it('a required channel cannot be turned off', async () => {
  const refused = await t.as('asha').notifications.preferences.put({
    category: 'security',
    channel: 'email',
    enabled: false,
  })
  expect(refused.status).toBe(409)
  await runWithContext(app, () => notify('asha', NewSignIn, { city: 'Kochi' }))
  await t.queue.run('notification-send')
  expect(t.mail.sent[0]?.subject).toBe('New sign-in to your account')
})

it('an announcement reaches everyone once', async () => {
  const book = { bookId: 'b-1', title: 'Persuasion' }
  await runWithContext(app, () => announce(['asha', 'ravi'], book))
  await t.queue.run('announce-book')
  await runWithContext(app, () => announce(['asha', 'ravi'], book))
  await t.queue.run('announce-book')
  for (const id of ['asha', 'ravi']) {
    expect((await t.as(id).notifications.get({ query: {} })).data?.meta.unread).toBe(1)
  }
})
