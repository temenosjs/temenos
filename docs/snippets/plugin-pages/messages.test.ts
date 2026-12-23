import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { load } from './test-env'

const { app: msg91App } = await load(() => import('./msg91'))
const { app: mailApp, app: resendApp } = await load(() => import('./resend'))
const others = [
  await load(() => import('./sendgrid')),
  await load(() => import('./ses')),
  await load(() => import('./postmark')),
  await load(() => import('./mailgun')),
  await load(() => import('./brevo')),
].map(({ app }) => app)
const { app: smtpApp } = await load(() => import('./smtp'))
const { app: smsApp, app: twilioApp } = await load(() => import('./twilio'))

// #region sms
it('texts the member a reminder', async () => {
  const t = testApp(smsApp) // nothing is sent, and no account is needed
  const body = { phone: '98765 43210', title: 'Dune', dueOn: '5 January' }
  await t.as('asha').reminders.post(body)
  await t.queue.run('sms-send') // sms.queue() sends in a job

  expect(t.sms.sent[0]).toMatchObject({ to: '+919876543210', template: 'due-reminder' })
  await t.stop()
})
// #endregion sms

// #region mail
it('mails the member a reminder', async () => {
  const t = testApp(mailApp) // nothing is sent, and no account is needed
  const body = { email: 'asha@example.com', title: 'Dune', dueOn: '5 January' }
  await t.as('asha')['reminder-mails'].post(body)
  await t.queue.run('mail-send') // mail.queue() sends in a job

  expect(t.mail.sent[0]).toMatchObject({
    to: 'asha@example.com',
    subject: '"Dune" is due on 5 January',
  })
  await t.stop()
})
// #endregion mail

it('every SMS page behaves as written', async () => {
  for (const app of [twilioApp, msg91App]) {
    const t = testApp(app)
    const body = { phone: '98765 43210', title: 'Dune', dueOn: '5 January' }
    expect((await t.as('asha').reminders.post(body)).data).toEqual({ queued: true })
    await t.queue.run('sms-send')
    expect(t.sms.sent[0]?.variables).toEqual({ title: 'Dune', dueOn: '5 January' })
    await t.stop()
  }
})

it('every mail page behaves as written', async () => {
  // the AWS client looks for its region at the first request
  const run = async () => {
    for (const app of [resendApp, smtpApp, ...others]) {
      const t = testApp(app)
      const body = { email: 'asha@example.com', title: 'Dune', dueOn: '5 January' }
      expect((await t.as('asha')['reminder-mails'].post(body)).data).toEqual({ queued: true })
      await t.queue.run('mail-send')
      expect(t.mail.sent).toHaveLength(1)
      await t.stop()
    }
  }
  await load(run)
})
