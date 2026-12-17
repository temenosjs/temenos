import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './welcome'

// #region test
it('a new member gets one welcome mail, sent in the background', async () => {
  const t = testApp(app)
  const joined = await t.client.members.post({ name: 'Asha', email: 'Asha@Example.com' })
  expect(joined.status).toBe(201)

  await t.events.flush() // the listener has run
  await t.queue.run('mail-send') // the queued mail is sent
  expect(t.mail.sent.map((m) => [m.to, m.subject])).toEqual([
    ['asha@example.com', 'Welcome to the library, Asha'],
  ])
  await t.stop()
})
// #endregion test
