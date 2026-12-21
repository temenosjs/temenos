import { describe, expect, it } from 'bun:test'
import { createElement as h } from 'react'
import { createApp, definePlugin, Mail, mail, mailTemplate, renderMail, t } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { testApp } from '../src/testing'

const quiet = { logger: { level: 'silent' as const } }

const DueSoon = mailTemplate('due-soon', {
  props: t.Object({ title: t.String(), dueOn: t.String() }),
  subject: (p) => `"${p.title}" is due on ${p.dueOn}`,
  render: (p) => h('p', null, `Please return ${p.title} by ${p.dueOn}.`),
})

/** An app whose route runs `body` and reports what it threw. */
function appWith(body: () => Promise<unknown>) {
  return createApp(quiet).get('/run', async () => {
    try {
      await body()
      return 'ok'
    } catch (error) {
      return `threw: ${(error as Error).message}`
    }
  })
}
const run = async (app: { handle: (r: Request) => Promise<Response> }) =>
  (await app.handle(new Request('http://localhost/run'))).text()

describe('mailTemplate()', () => {
  it('needs a lower-case name', () => {
    expect(() =>
      mailTemplate('DueSoon', { props: t.Object({}), subject: 's', render: () => '' }),
    ).toThrow(TemenosConfigError)
  })
})

describe('mail.send()', () => {
  it('renders a React template to html and text, with the template subject', async () => {
    const app = appWith(() =>
      mail.send({
        to: 'asha@example.com',
        template: DueSoon,
        props: { title: 'Emma', dueOn: '25 Dec' },
      }),
    )
    const tapp = testApp(app)
    expect(await run(app)).toBe('ok')
    const [sent] = tapp.mail.sent
    expect(sent).toMatchObject({
      to: 'asha@example.com',
      subject: '"Emma" is due on 25 Dec',
      template: 'due-soon',
      props: { title: 'Emma', dueOn: '25 Dec' },
      text: 'Please return Emma by 25 Dec.',
    })
    expect(sent?.html).toContain('<p>Please return Emma by 25 Dec.</p>')
    await tapp.stop()
  })

  it('accepts an html string from a template, and a subject override', async () => {
    const Plain = mailTemplate('plain', {
      props: t.Object({ n: t.String() }),
      subject: 'Hello',
      render: (p) => `<b>${p.n}</b>`,
      text: (p) => `text ${p.n}`,
    })
    const app = appWith(() =>
      mail.send({ to: 'a@b.co', template: Plain, props: { n: 'x' }, subject: 'Override' }),
    )
    const tapp = testApp(app)
    await run(app)
    expect(tapp.mail.sent[0]).toMatchObject({
      subject: 'Override',
      html: '<b>x</b>',
      text: 'text x',
    })
    await tapp.stop()
  })

  it('rejects props that do not match the template schema', async () => {
    const app = appWith(() =>
      mail.send({ to: 'a@b.co', template: DueSoon, props: { title: 1 } as never }),
    )
    const tapp = testApp(app)
    expect(await run(app)).toContain("mail template 'due-soon': the props do not match")
    expect(tapp.mail.sent).toHaveLength(0)
    await tapp.stop()
  })

  it('sends plain html mail with from and replyTo', async () => {
    const app = appWith(() =>
      mail.send({
        to: ['a@b.co', 'c@d.co'],
        subject: 'Hi',
        html: '<p>x</p>',
        from: 'lib@x.co',
        replyTo: 'help@x.co',
      }),
    )
    const tapp = testApp(app)
    await run(app)
    expect(tapp.mail.sent[0]).toEqual({
      to: ['a@b.co', 'c@d.co'],
      subject: 'Hi',
      html: '<p>x</p>',
      from: 'lib@x.co',
      replyTo: 'help@x.co',
    })
    await tapp.stop()
  })

  it('with no provider it prints in development and fails in production', async () => {
    const app = appWith(() =>
      mail.send({ to: 'a@b.co', subject: 'Hi', html: '<p>hello there</p>' }),
    )
    expect(await run(app)).toBe('ok')
    const env = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      expect(await run(app)).toContain('needs a Mail provider')
    } finally {
      if (env === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = env
    }
  })
})

describe('mail.queue()', () => {
  it('renders now and queues one mail-send job; running it sends the rendered mail', async () => {
    const app = appWith(() =>
      mail.queue({
        to: 'asha@example.com',
        template: DueSoon,
        props: { title: 'Emma', dueOn: '25 Dec' },
      }),
    )
    const tapp = testApp(app)
    await run(app)
    expect(tapp.mail.sent).toHaveLength(0)
    const [queued] = tapp.queue.scheduled('mail-send')
    const payload = queued?.payload as { message: Record<string, unknown> }
    expect(payload.message).toMatchObject({
      subject: '"Emma" is due on 25 Dec',
      template: 'due-soon',
    })
    expect(payload.message.props).toBeUndefined() // props are not kept in the queue
    expect(typeof payload.message.idempotencyKey).toBe('string')
    expect(queued?.options?.retry).toEqual({ attempts: 5, backoff: 'exponential', delay: 30 })

    await tapp.queue.run('mail-send')
    expect(tapp.mail.sent).toHaveLength(1)
    expect(tapp.mail.sent[0]?.idempotencyKey).toBe(payload.message.idempotencyKey as string)
    await tapp.stop()
  })

  it('without a queue plugin it still sends, from memory', async () => {
    const sent: unknown[] = []
    const fake = definePlugin({
      name: 'fake-mail',
      provides: Mail,
      setup: ({ provide }) => provide(Mail, { send: async (m) => void sent.push(m) as undefined }),
    })()
    const app = createApp(quiet)
      .use(fake)
      .get('/run', async () => {
        await mail.queue({ to: 'a@b.co', subject: 'Hi', text: 'x' })
        return 'ok'
      })
    await run(app)
    await Bun.sleep(50)
    expect(sent).toHaveLength(1)
  })
})

describe('renderMail()', () => {
  it('renders like mail.send, with no app and no provider', async () => {
    const rendered = await renderMail(DueSoon, { title: 'Emma', dueOn: '25 Dec' })
    expect(rendered.subject).toBe('"Emma" is due on 25 Dec')
    expect(rendered.html).toContain('<p>Please return Emma by 25 Dec.</p>')
    expect(rendered.text).toBe('Please return Emma by 25 Dec.')
  })

  it('keeps an html string as it is, with no text unless the template gives one', async () => {
    const Plain = mailTemplate('fine-notice', {
      props: t.Object({ amount: t.Number() }),
      subject: 'A fine on your account',
      render: (p) => `<p>You owe ${p.amount}.</p>`,
    })
    expect(await renderMail(Plain, { amount: 40 })).toEqual({
      subject: 'A fine on your account',
      html: '<p>You owe 40.</p>',
    })
  })

  it('checks the props against the schema', async () => {
    await expect(
      renderMail(DueSoon, { title: 'Emma' } as unknown as { title: string; dueOn: string }),
    ).rejects.toThrow(/dueOn/)
  })
})
