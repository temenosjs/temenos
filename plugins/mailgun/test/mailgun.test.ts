import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { Mail } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { MailgunError, mailgun } from '../src'

const FROM = 'Library <library@example.com>'
const accepted = () => Response.json({ id: 'id_1', message: 'Queued. Thank you.' })

interface Call {
  url: string
  init: RequestInit
}
const calls: Call[] = []
let reply: () => Response | Promise<Response> = accepted
let spy: ReturnType<typeof spyOn>

beforeAll(() => {
  process.env.MAILGUN_API_KEY = 'key_1'
  process.env.MAILGUN_DOMAIN = 'mg.example.com'
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return reply()
  }) as never)
})
afterAll(() => spy.mockRestore())
afterEach(() => {
  calls.length = 0
  reply = accepted
})

const formOf = (call?: Call) => call?.init.body as FormData
const headersOf = (call?: Call) => call?.init.headers as Record<string, string>

/** Sends one mail and answers with the error it throws. */
async function failure(): Promise<MailgunError> {
  const { provider, stop } = await startProvider(mailgun({ from: FROM }), Mail)
  const error = await provider.send({ to: 'a@b.co', subject: 's', text: 'x' }).then(
    () => undefined,
    (e) => e,
  )
  await stop?.()
  return error as MailgunError
}

describe('@temenosjs/mailgun', () => {
  it('posts the mail with the key, default sender and reply-to, and returns the id', async () => {
    const { provider, stop } = await startProvider(
      mailgun({ from: FROM, replyTo: 'help@example.com' }),
      Mail,
    )
    const result = await provider.send({
      to: 'asha@example.com',
      subject: 'Due soon',
      html: '<p>Dune</p>',
      text: 'Dune',
    })
    expect(result).toEqual({ id: 'id_1' })
    expect(calls[0]?.url).toBe('https://api.mailgun.net/v3/mg.example.com/messages')
    expect(headersOf(calls[0]).authorization).toBe(`Basic ${btoa('api:key_1')}`)
    expect([...formOf(calls[0]).entries()]).toEqual([
      ['from', FROM],
      ['to', 'asha@example.com'],
      ['subject', 'Due soon'],
      ['text', 'Dune'],
      ['html', '<p>Dune</p>'],
      ['h:Reply-To', 'help@example.com'],
    ])
    await stop?.()
  })

  it('sends to several people, on the EU host for an EU domain', async () => {
    const { provider, stop } = await startProvider(mailgun({ from: FROM, region: 'eu' }), Mail)
    await provider.send({ to: ['asha@example.com', 'ravi@example.com'], subject: 's', text: 'x' })
    expect(calls[0]?.url).toBe('https://api.eu.mailgun.net/v3/mg.example.com/messages')
    expect(formOf(calls[0]).getAll('to')).toEqual(['asha@example.com', 'ravi@example.com'])
    await stop?.()
  })

  it('shows the plain-text answer to a refused key', async () => {
    reply = () => new Response('Forbidden', { status: 401 })
    expect(await failure()).toMatchObject({
      message: 'Mailgun answered 401: Forbidden',
      retryable: false,
    })
  })

  it('tells a refusal from a failure that may pass', async () => {
    reply = () => Response.json({ message: 'to parameter is not a valid address' }, { status: 400 })
    const bad = await failure()
    expect(bad).toBeInstanceOf(MailgunError)
    expect(bad).toMatchObject({ retryable: false })
    expect(bad.message).toContain('not a valid address')

    reply = () => new Response('slow down', { status: 429 })
    expect(await failure()).toMatchObject({ status: 429, retryable: true })
    reply = () => new Response('<html>bad gateway</html>', { status: 502 })
    expect(await failure()).toMatchObject({ status: 502, retryable: true })
    reply = () => Promise.reject(new Error('connection reset'))
    const lost = await failure()
    expect(lost).toMatchObject({ status: undefined, retryable: true })
    expect(lost.message).toContain('connection reset')
  })
})

mailContract('@temenosjs/mailgun', async () => {
  const { provider, stop } = await startProvider(mailgun({ from: FROM }), Mail)
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => new Response('down', { status: 500 })
    },
  }
})
