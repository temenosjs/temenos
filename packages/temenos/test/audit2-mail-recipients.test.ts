import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, mail, mailTemplate, runWithContext, t } from '../src'
import { type TestApp, testApp } from '../src/testing'

let app: TestApp<ReturnType<typeof createApp>>
const start = () => {
  app = testApp(createApp({ logger: { level: 'silent' } }))
  return app
}
afterEach(() => app?.stop())

const send = (message: Record<string, unknown>) =>
  runWithContext(app, () =>
    mail.send({ subject: 'Your book is due', text: 'Emma', ...message } as never),
  )

describe('who a mail goes to', () => {
  it('each recipient entry is exactly one address; several go in an array', async () => {
    start()
    for (const to of [
      'asha@library.example, ravi@elsewhere.example',
      'asha@library.example; ravi@elsewhere.example',
      'asha@library.example\r\nBcc: ravi@elsewhere.example',
      'asha@library.example\nravi@elsewhere.example',
      'asha@library.example\u0000',
      '"asha@library.example" <ravi@elsewhere.example>',
      'Asha <asha@library.example>, Ravi <ravi@elsewhere.example>',
      'Asha <asha@library.example> <ravi@elsewhere.example>',
      'asha@library.example ravi@elsewhere.example',
      'Asha, Ravi <ravi@elsewhere.example>',
      'not an address',
      '',
    ]) {
      await expect(send({ to })).rejects.toThrow(/one email address/)
      await expect(send({ to: ['mei@library.example', to] })).rejects.toThrow(/one email address/)
      await expect(send({ to: 'mei@library.example', replyTo: to || 'x' })).rejects.toThrow(
        /one email address/,
      )
      await expect(send({ to: 'mei@library.example', from: to || 'x' })).rejects.toThrow(
        /one email address/,
      )
    }
    await expect(send({ to: [] })).rejects.toThrow(/at least one/)
    await expect(
      runWithContext(app, () =>
        mail.queue({ to: 'a@b.example, c@d.example', subject: 's', text: 't' }),
      ),
    ).rejects.toThrow(/one email address/)
    expect(app.mail.sent).toEqual([])
  })

  it('one address, a display name, and an array of them are sent as given', async () => {
    start()
    await send({ to: 'asha@library.example' })
    await send({
      to: ['Asha Rao <asha@library.example>', '"Rao, Ravi" <ravi@library.example>'],
      from: 'City Library <desk@library.example>',
      replyTo: 'desk+loans@library.example',
    })
    await send({ to: 'आशा <asha@पुस्तकालय.example>' })
    expect(app.mail.sent.map((m) => m.to)).toEqual([
      'asha@library.example',
      ['Asha Rao <asha@library.example>', '"Rao, Ravi" <ravi@library.example>'],
      'आशा <asha@पुस्तकालय.example>',
    ])
    expect(app.mail.sent[1]).toMatchObject({
      from: 'City Library <desk@library.example>',
      replyTo: 'desk+loans@library.example',
    })
  })

  it('a subject is one line', async () => {
    start()
    await expect(
      send({ to: 'asha@library.example', subject: 'Welcome Asha\r\nBcc: ravi@elsewhere.example' }),
    ).rejects.toThrow(/subject/)
    const Welcome = mailTemplate('welcome', {
      props: t.Object({ name: t.String() }),
      subject: (p) => `Welcome ${p.name}`,
      render: () => '<p>Hello</p>',
    })
    await expect(
      runWithContext(app, () =>
        mail.send({ to: 'asha@library.example', template: Welcome, props: { name: 'Asha\nX: 1' } }),
      ),
    ).rejects.toThrow(/subject/)
    expect(app.mail.sent).toEqual([])
  })
})
