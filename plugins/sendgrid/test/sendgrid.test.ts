import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { Mail } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { SendGridError, sendgrid } from '../src'

const FROM = 'Library <library@example.com>'
const accepted = () => new Response(null, { status: 202, headers: { 'x-message-id': 'id_1' } })

interface Call {
  url: string
  init: RequestInit
}
const calls: Call[] = []
let reply: () => Response | Promise<Response> = accepted
let spy: ReturnType<typeof spyOn>

beforeAll(() => {
  process.env.SENDGRID_API_KEY = 'SG.test'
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

const headersOf = (call?: Call) => call?.init.headers as Record<string, string>
const bodyOf = (call?: Call) => JSON.parse(call?.init.body as string)

/** Sends one mail and answers with the error it throws. */
async function failure(): Promise<SendGridError> {
  const { provider, stop } = await startProvider(sendgrid({ from: FROM }), Mail)
  const error = await provider.send({ to: 'a@b.co', subject: 's', text: 'x' }).then(
    () => undefined,
    (e) => e,
  )
  await stop?.()
  return error as SendGridError
}

describe('@temenosjs/sendgrid', () => {
  it('posts the mail with the key, default sender and reply-to, and returns the id', async () => {
    const { provider, stop } = await startProvider(
      sendgrid({ from: FROM, replyTo: 'help@example.com' }),
      Mail,
    )
    const result = await provider.send({
      to: 'asha@example.com',
      subject: 'Due soon',
      html: '<p>Dune</p>',
      text: 'Dune',
    })
    expect(result).toEqual({ id: 'id_1' })
    expect(calls[0]?.url).toBe('https://api.sendgrid.com/v3/mail/send')
    expect(headersOf(calls[0]).authorization).toBe('Bearer SG.test')
    expect(bodyOf(calls[0])).toEqual({
      personalizations: [{ to: [{ email: 'asha@example.com' }] }],
      from: { email: 'library@example.com', name: 'Library' },
      reply_to: { email: 'help@example.com' },
      subject: 'Due soon',
      content: [
        { type: 'text/plain', value: 'Dune' },
        { type: 'text/html', value: '<p>Dune</p>' },
      ],
    })
    await stop?.()
  })

  it('names each address once, reads quoted names, and calls the EU host for an EU key', async () => {
    const { provider, stop } = await startProvider(sendgrid({ from: FROM, region: 'eu' }), Mail)
    await provider.send({
      to: ['Asha <asha@example.com>', 'ASHA@example.com', 'ravi@example.com'],
      from: '"Library, \\"Main\\"" <main@example.com>',
      subject: 's',
      text: 'x',
    })
    expect(calls[0]?.url).toBe('https://api.eu.sendgrid.com/v3/mail/send')
    const body = bodyOf(calls[0])
    expect(body.personalizations[0].to).toEqual([
      { email: 'ASHA@example.com' },
      { email: 'ravi@example.com' },
    ])
    expect(body.from).toEqual({ email: 'main@example.com', name: 'Library, "Main"' })
    expect(body.content).toEqual([{ type: 'text/plain', value: 'x' }])
    await stop?.()
  })

  it('tells a refusal from a failure that may pass', async () => {
    reply = () =>
      Response.json(
        { errors: [{ message: 'not a verified sender', field: 'from' }] },
        { status: 403 },
      )
    const bad = await failure()
    expect(bad).toBeInstanceOf(SendGridError)
    expect(bad).toMatchObject({ retryable: false })
    expect(bad.message).toContain('from: not a verified sender')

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

mailContract('@temenosjs/sendgrid', async () => {
  const { provider, stop } = await startProvider(sendgrid({ from: FROM }), Mail)
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => new Response('down', { status: 500 })
    },
  }
})
