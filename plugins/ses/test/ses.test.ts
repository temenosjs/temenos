import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, definePlugin, Mail } from 'temenos'
import { mailContract, startProvider } from 'temenos/testing/contracts'
import { SesError, ses } from '../src'

const FROM = 'Library <library@example.com>'
const accepted = () => Response.json({ MessageId: 'id_1' })

/** Stands in for SES on a real port: the AWS SDK signs and sends its requests to it. */
const calls: { path: string; authorization: string; body: Record<string, any> }[] = []
let reply: () => Response = accepted
let server: ReturnType<typeof Bun.serve>
let endpoint = ''

const saved = { ...process.env }
beforeAll(() => {
  process.env.AWS_ACCESS_KEY_ID = 'test'
  process.env.AWS_SECRET_ACCESS_KEY = 'test'
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      calls.push({
        path: `${request.method} ${new URL(request.url).pathname}`,
        authorization: request.headers.get('authorization') ?? '',
        body: (await request.json()) as Record<string, unknown>,
      })
      return reply()
    },
  })
  endpoint = `http://localhost:${server.port}`
})
afterAll(async () => {
  await server.stop(true)
  for (const key of [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_REGION',
    'AWS_DEFAULT_REGION',
  ])
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
})
afterEach(() => {
  calls.length = 0
  reply = accepted
})

const awsError = (type: string, status: number) => () =>
  Response.json({ message: `${type} happened` }, { status, headers: { 'x-amzn-errortype': type } })

async function failure(at = endpoint): Promise<SesError> {
  const { provider, stop } = await startProvider(ses({ from: FROM, endpoint: at }), Mail)
  const error = await provider.send({ to: 'a@b.co', subject: 's', text: 'x' }).then(
    () => undefined,
    (e) => e,
  )
  await stop?.()
  return error as SesError
}

describe('@temenosjs/ses', () => {
  it('sends a signed request with the default sender and reply-to, and returns the id', async () => {
    const { provider, stop } = await startProvider(
      ses({
        from: FROM,
        replyTo: 'help@example.com',
        region: 'ap-south-1',
        configurationSet: 'library',
        endpoint,
      }),
      Mail,
    )
    const result = await provider.send({
      to: ['asha@example.com', 'ravi@example.com'],
      subject: 'Due soon',
      html: '<p>Dune</p>',
      text: 'Dune',
    })
    expect(result).toEqual({ id: 'id_1' })
    expect(calls[0]?.path).toBe('POST /v2/email/outbound-emails')
    expect(calls[0]?.authorization).toContain('/ap-south-1/ses/aws4_request')
    expect(calls[0]?.body).toEqual({
      FromEmailAddress: FROM,
      Destination: { ToAddresses: ['asha@example.com', 'ravi@example.com'] },
      ReplyToAddresses: ['help@example.com'],
      ConfigurationSetName: 'library',
      Content: {
        Simple: {
          Subject: { Data: 'Due soon', Charset: 'UTF-8' },
          Body: {
            Html: { Data: '<p>Dune</p>', Charset: 'UTF-8' },
            Text: { Data: 'Dune', Charset: 'UTF-8' },
          },
        },
      },
    })
    await stop?.()
  })

  it('encodes a sender name that is not ASCII, in words of at most 75 characters', async () => {
    const { provider, stop } = await startProvider(ses({ from: FROM, endpoint }), Mail)
    const name = 'केंद्रीय पुस्तकालय, तिरुवनंतपुरम 📚'
    await provider.send({
      to: 'a@b.co',
      from: `"${name}" <library@example.com>`,
      subject: 's',
      text: 'x',
    })
    const sent = calls[0]?.body.FromEmailAddress as string
    expect(sent).toMatch(/^[\x20-\x7e]+ <library@example\.com>$/)
    const words = sent.replace(' <library@example.com>', '').split(' ')
    expect(words.length).toBeGreaterThan(1)
    expect(words.every((w) => w.length <= 75)).toBe(true)
    const decoded = words.map((w) =>
      Buffer.from(w.slice('=?UTF-8?B?'.length, -2), 'base64').toString(),
    )
    expect(decoded.join('')).toBe(name)
    await stop?.()
  })

  it('tells a refusal from a failure that may pass', async () => {
    reply = awsError('MessageRejected', 400)
    const bad = await failure()
    expect(bad).toBeInstanceOf(SesError)
    expect(bad).toMatchObject({ status: 400, retryable: false, code: 'MessageRejected' })
    expect(bad.message).toContain('MessageRejected happened')

    reply = awsError('TooManyRequestsException', 429)
    expect(await failure()).toMatchObject({ status: 429, retryable: true })
    // nothing listens there
    expect(await failure('http://localhost:1')).toMatchObject({
      status: undefined,
      retryable: true,
    })
  })

  it('stops the app at start when no region is known', async () => {
    delete process.env.AWS_REGION
    delete process.env.AWS_DEFAULT_REGION
    const lines: string[] = []
    const watch = definePlugin({
      name: 'watch',
      temenos: '^1',
      setup: ({ onLog }) => onLog((record) => void lines.push(JSON.stringify(record))),
    })
    const app = createApp({ logger: { level: 'error' } })
      .use(watch())
      .use(ses({ from: FROM }))
    expect((await app.handle(new Request('http://localhost/'))).status).toBe(500)
    expect(lines.join('\n')).toContain('set the AWS_REGION environment variable')
  })
})

mailContract('@temenosjs/ses', async () => {
  const { provider, stop } = await startProvider(ses({ from: FROM, endpoint }), Mail)
  return {
    provider,
    stop,
    failNext: () => {
      reply = awsError('InternalFailure', 500)
    },
  }
})
