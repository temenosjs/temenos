import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { Mail, type MailProvider } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { SmtpError, smtp } from '../src'
import { fakeSmtp } from './fake-server'

let server: Awaited<ReturnType<typeof fakeSmtp>>
beforeAll(async () => {
  server = await fakeSmtp()
  process.env.SMTP_URL = `smtp://reader:s3cret@127.0.0.1:${server.port}`
})
afterAll(() => server.stop())
beforeEach(() => {
  server.received.length = 0
})

type Message = Parameters<MailProvider['send']>[0]
const send = async (
  message: Message,
  options: Parameters<typeof smtp>[0] = { from: 'Library <library@example.com>' },
) => {
  const { provider, stop } = await startProvider(smtp(options), Mail)
  try {
    return await provider.send(message).catch((error: unknown) => error)
  } finally {
    await stop()
  }
}

describe('@temenosjs/smtp', () => {
  it('sends over SMTP with the login from SMTP_URL, the default sender and an html/text body', async () => {
    const result = await send({
      to: 'asha@example.com',
      subject: 'Your book is due',
      html: '<p>Return Dune by Friday.</p>',
      text: 'Return Dune by Friday.',
    })
    expect(result).toMatchObject({ id: expect.stringContaining('@') })
    const [got] = server.received
    expect(got).toMatchObject({
      from: 'library@example.com',
      to: ['asha@example.com'],
      user: 'reader',
    })
    expect(got?.data).toContain('Subject: Your book is due')
    expect(got?.data).toContain('From: Library <library@example.com>')
    expect(got?.data).toContain('Return Dune by Friday.')
    expect(got?.data).toContain('text/html')
  })

  it('takes several recipients, a sender and reply-to per mail, and the plugin reply-to as default', async () => {
    await send(
      {
        to: ['a@example.com', 'b@example.com'],
        subject: 'Hi',
        text: 'x',
        from: 'Desk <desk@example.com>',
        replyTo: 'help@example.com',
      },
      { from: 'Library <library@example.com>', replyTo: 'default@example.com' },
    )
    expect(server.received[0]?.to).toEqual(['a@example.com', 'b@example.com'])
    expect(server.received[0]?.from).toBe('desk@example.com')
    expect(server.received[0]?.data).toContain('Reply-To: help@example.com')
    await send(
      { to: 'a@example.com', subject: 'Hi', text: 'x' },
      { from: 'Library <library@example.com>', replyTo: 'default@example.com' },
    )
    expect(server.received[1]?.data).toContain('Reply-To: default@example.com')
  })

  it('makes the Message-ID from the idempotency key, so a receiver can drop a duplicate', async () => {
    await send({ to: 'a@example.com', subject: 'Hi', text: 'x', idempotencyKey: 'loan-7:due' })
    expect(server.received[0]?.data).toContain('Message-ID: <loan-7%3Adue@example.com>')
  })

  it('works with the connection pool on', async () => {
    const result = await send(
      { to: 'a@example.com', subject: 'Return Dune', html: '<p>Return Dune</p>' },
      { from: 'library@example.com', pool: true },
    )
    expect(result).not.toBeInstanceOf(Error)
    expect(server.received[0]?.data).toContain('Subject: Return Dune')
  })

  it('a refusal (5xx) throws a SmtpError that is not retryable; a temporary one (4xx) is', async () => {
    server.failNext('550')
    const refused = (await send({
      to: 'x@example.com',
      subject: 'Hi',
      text: 'x',
    })) as SmtpError
    expect(refused).toBeInstanceOf(SmtpError)
    expect(refused).toMatchObject({ responseCode: 550, retryable: false })

    server.failNext('450')
    const busy = (await send({ to: 'x@example.com', subject: 'Hi', text: 'x' })) as SmtpError
    expect(busy).toMatchObject({ responseCode: 450, retryable: true })
  })

  it('an unreachable server is a retryable SmtpError; the message carries no password', async () => {
    const saved = process.env.SMTP_URL
    process.env.SMTP_URL = 'smtp://reader:s3cret@127.0.0.1:1'
    try {
      const down = (await send({ to: 'x@example.com', subject: 'Hi', text: 'x' })) as SmtpError
      expect(down).toBeInstanceOf(SmtpError)
      expect(down.retryable).toBe(true)
      expect(down.message).not.toContain('s3cret')
    } finally {
      process.env.SMTP_URL = saved
    }
  })
})

mailContract('@temenosjs/smtp', async () => {
  const { provider, stop } = await startProvider(
    smtp({ from: 'Library <library@example.com>' }),
    Mail,
  )
  return { provider, stop, failNext: () => server.failNext('550') }
})
