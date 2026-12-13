import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, overdueDigest } from './digest'

// #region digest
it('the digest queues one mail per member, and nothing is really sent', async () => {
  const t = testApp(app)
  await app.handle(new Request('http://localhost/none')) // starts the plugins
  expect(t.queue.cron).toEqual([
    { job: 'overdue-digest', cron: '0 8 * * *', timezone: 'Asia/Kolkata' },
  ])

  await t.queue.run(overdueDigest.cronName) // the cron job, now
  await t.queue.run('mail-send') // the queued mails
  expect(t.mail.sent.map((m) => m.subject)).toEqual([
    '"Emma" is 3 days overdue',
    '"Persuasion" is 1 day overdue',
  ])
  await t.stop()
})
// #endregion digest
