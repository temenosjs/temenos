import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { createApp, Mail, mail, mailTemplate, t } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { ResendError, resend } from '../src'

const quiet = { logger: { level: 'silent' as const } }

const calls: { url: string; init: RequestInit }[] = []
let reply: () => Response = () => Response.json({ id: 'em_1' })
let spy: ReturnType<typeof spyOn>
beforeAll(() => {
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return reply()
  }) as never)
})
afterAll(() => spy.mockRestore())
afterEach(() => {
  calls.length = 0
  reply = () => Response.json({ id: 'em_1' })
})

const Due = mailTemplate('due', {
  props: t.Object({ title: t.String() }),
  subject: (p) => `${p.title} is due`,
  render: (p) => `<p>${p.title}</p>`,
})

beforeAll(() => {
  process.env.RESEND_API_KEY = 're_test_key'
})

const send = async (body: () => Promise<unknown>) => {
  let outcome: unknown
  const app = createApp(quiet)
    .use(resend({ from: 'Library <library@example.com>', replyTo: 'help@example.com' }))
    .get('/run', async () => {
      try {
        outcome = await body()
      } catch (error) {
        outcome = error
      }
      return 'ok'
    })
  await app.handle(new Request('http://localhost/run'))
  return outcome
}

describe('@temenosjs/resend', () => {
  it('posts to the Resend API with the key, default sender and reply-to, and returns the id', async () => {
    const result = await send(() =>
      mail.send({ to: 'asha@example.com', template: Due, props: { title: 'Emma' } }),
    )
    expect(result).toEqual({ id: 'em_1' })
    const [call] = calls
    expect(call?.url).toBe('https://api.resend.com/emails')
    const headers = call?.init.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer re_test_key')
    expect(JSON.parse(call?.init.body as string)).toEqual({
      from: 'Library <library@example.com>',
      to: 'asha@example.com',
      subject: 'Emma is due',
      html: '<p>Emma</p>',
      reply_to: 'help@example.com',
    })
  })

  it('a mail can set its own sender, and a queued mail carries its idempotency key', async () => {
    await send(async () => {
      await mail.queue({ to: 'a@b.co', subject: 'Hi', text: 'x', from: 'Other <o@example.com>' })
      await Bun.sleep(50)
    })
    const [call] = calls
    expect(JSON.parse(call?.init.body as string).from).toBe('Other <o@example.com>')
    expect(((call?.init.headers ?? {}) as Record<string, string>)['idempotency-key']).toMatch(
      /^[0-9a-f-]{36}$/,
    )
  })

  it('throws a retryable error for 429 and 5xx, and a permanent one for a bad request', async () => {
    reply = () => Response.json({ message: 'slow down' }, { status: 429 })
    const limited = (await send(() =>
      mail.send({ to: 'a@b.co', subject: 's', text: 'x' }),
    )) as ResendError
    expect(limited).toBeInstanceOf(ResendError)
    expect(limited).toMatchObject({ status: 429, retryable: true })
    expect(limited.message).toContain('slow down')

    reply = () => Response.json({ message: 'invalid from' }, { status: 422 })
    const bad = (await send(() =>
      mail.send({ to: 'a@b.co', subject: 's', text: 'x' }),
    )) as ResendError
    expect(bad).toMatchObject({ status: 422, retryable: false })
  })
})

mailContract('@temenosjs/resend', async () => {
  const { provider, stop } = await startProvider(
    resend({ from: 'Library <library@example.com>' }),
    Mail,
  )
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => Response.json({ message: 'down' }, { status: 500 })
    },
  }
})
