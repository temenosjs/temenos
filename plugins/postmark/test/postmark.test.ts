import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { Mail } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { PostmarkError, postmark } from '../src'

const FROM = 'Library <library@example.com>'
const accepted = () => Response.json({ ErrorCode: 0, Message: 'OK', MessageID: 'id_1' })

interface Call {
  url: string
  init: RequestInit
}
const calls: Call[] = []
let reply: () => Response | Promise<Response> = accepted
let spy: ReturnType<typeof spyOn>

beforeAll(() => {
  process.env.POSTMARK_SERVER_TOKEN = 'token_1'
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
async function failure(): Promise<PostmarkError> {
  const { provider, stop } = await startProvider(postmark({ from: FROM }), Mail)
  const error = await provider.send({ to: 'a@b.co', subject: 's', text: 'x' }).then(
    () => undefined,
    (e) => e,
  )
  await stop?.()
  return error as PostmarkError
}

describe('@temenosjs/postmark', () => {
  it('posts the mail with the key, default sender and reply-to, and returns the id', async () => {
    const { provider, stop } = await startProvider(
      postmark({ from: FROM, replyTo: 'help@example.com' }),
      Mail,
    )
    const result = await provider.send({
      to: 'asha@example.com',
      subject: 'Due soon',
      html: '<p>Dune</p>',
      text: 'Dune',
    })
    expect(result).toEqual({ id: 'id_1' })
    expect(calls[0]?.url).toBe('https://api.postmarkapp.com/email')
    expect(headersOf(calls[0])['x-postmark-server-token']).toBe('token_1')
    expect(bodyOf(calls[0])).toEqual({
      From: FROM,
      To: 'asha@example.com',
      Subject: 'Due soon',
      HtmlBody: '<p>Dune</p>',
      TextBody: 'Dune',
      ReplyTo: 'help@example.com',
    })
    await stop?.()
  })

  it('sends one mail to several people, through the stream you name', async () => {
    const { provider, stop } = await startProvider(
      postmark({ from: FROM, messageStream: 'reminders' }),
      Mail,
    )
    await provider.send({ to: ['asha@example.com', 'ravi@example.com'], subject: 's', text: 'x' })
    expect(bodyOf(calls[0])).toMatchObject({
      To: 'asha@example.com, ravi@example.com',
      MessageStream: 'reminders',
    })
    await stop?.()
  })

  it('tells a refusal from a failure that may pass', async () => {
    reply = () => Response.json({ ErrorCode: 406, Message: 'inactive recipient' }, { status: 422 })
    const bad = await failure()
    expect(bad).toBeInstanceOf(PostmarkError)
    expect(bad).toMatchObject({ retryable: false, code: 406 })
    expect(bad.message).toContain('inactive recipient')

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

mailContract('@temenosjs/postmark', async () => {
  const { provider, stop } = await startProvider(postmark({ from: FROM }), Mail)
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => new Response('down', { status: 500 })
    },
  }
})
