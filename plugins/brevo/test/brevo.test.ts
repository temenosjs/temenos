import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { Mail } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { BrevoError, brevo } from '../src'

const FROM = 'Library <library@example.com>'
const accepted = () => Response.json({ messageId: 'id_1' }, { status: 201 })

interface Call {
  url: string
  init: RequestInit
}
const calls: Call[] = []
let reply: () => Response | Promise<Response> = accepted
let spy: ReturnType<typeof spyOn>

beforeAll(() => {
  process.env.BREVO_API_KEY = 'xkeysib-1'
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
async function failure(): Promise<BrevoError> {
  const { provider, stop } = await startProvider(brevo({ from: FROM }), Mail)
  const error = await provider.send({ to: 'a@b.co', subject: 's', text: 'x' }).then(
    () => undefined,
    (e) => e,
  )
  await stop?.()
  return error as BrevoError
}

describe('@temenosjs/brevo', () => {
  it('posts the mail with the key, default sender and reply-to, and returns the id', async () => {
    const { provider, stop } = await startProvider(
      brevo({ from: FROM, replyTo: 'help@example.com' }),
      Mail,
    )
    const result = await provider.send({
      to: 'asha@example.com',
      subject: 'Due soon',
      html: '<p>Dune</p>',
      text: 'Dune',
    })
    expect(result).toEqual({ id: 'id_1' })
    expect(calls[0]?.url).toBe('https://api.brevo.com/v3/smtp/email')
    expect(headersOf(calls[0])['api-key']).toBe('xkeysib-1')
    expect(bodyOf(calls[0])).toEqual({
      sender: { email: 'library@example.com', name: 'Library' },
      to: [{ email: 'asha@example.com' }],
      subject: 'Due soon',
      htmlContent: '<p>Dune</p>',
      textContent: 'Dune',
      replyTo: { email: 'help@example.com' },
    })
    await stop?.()
  })

  it('sends the idempotency key as a UUID, and takes "seen before" as sent', async () => {
    const { provider, stop } = await startProvider(brevo({ from: FROM }), Mail)
    const uuid = crypto.randomUUID()
    const mail = { to: 'asha@example.com', subject: 's', text: 'x' }
    await provider.send({ ...mail, idempotencyKey: uuid })
    await provider.send({ ...mail, idempotencyKey: 'loan-7' })
    await provider.send({ ...mail, idempotencyKey: 'loan-7' })
    const keys = calls.map((c) => bodyOf(c).headers.idempotencyKey)
    expect(keys[0]).toBe(uuid)
    expect(keys[1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(keys[2]).toBe(keys[1])

    reply = () =>
      Response.json({ code: 'duplicate_parameter', message: 'duplicate key' }, { status: 400 })
    expect(await provider.send({ ...mail, idempotencyKey: uuid })).toBeUndefined()
    // without a key of ours it is a real refusal
    await expect(provider.send(mail)).rejects.toMatchObject({ code: 'duplicate_parameter' })
    await stop?.()
  })

  it('tells a refusal from a failure that may pass', async () => {
    reply = () =>
      Response.json({ code: 'invalid_parameter', message: 'sender is not valid' }, { status: 400 })
    const bad = await failure()
    expect(bad).toBeInstanceOf(BrevoError)
    expect(bad).toMatchObject({ retryable: false, code: 'invalid_parameter' })
    expect(bad.message).toContain('sender is not valid')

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

mailContract('@temenosjs/brevo', async () => {
  const { provider, stop } = await startProvider(brevo({ from: FROM }), Mail)
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => new Response('down', { status: 500 })
    },
  }
})
