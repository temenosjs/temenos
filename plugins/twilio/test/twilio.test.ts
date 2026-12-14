import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { Sms, type SmsProvider } from 'temenos'
import { smsContract, startProvider } from 'temenos/testing/contracts'
import { TwilioError, twilio } from '../src'

const SID = 'AC00000000000000000000000000000000'
const CONTENT = 'HX00000000000000000000000000000001'
const SERVICE = 'MG00000000000000000000000000000001'
const calls: { url: string; init: RequestInit }[] = []
let reply: () => Response = () => Response.json({ sid: 'SM1', status: 'queued' }, { status: 201 })
let spy: ReturnType<typeof spyOn>

beforeAll(() => {
  process.env.TWILIO_ACCOUNT_SID = SID
  process.env.TWILIO_AUTH_TOKEN = 'tok_secret'
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return reply()
  }) as never)
})
afterAll(() => spy.mockRestore())
afterEach(() => {
  calls.length = 0
  reply = () => Response.json({ sid: 'SM1', status: 'queued' }, { status: 201 })
})

const options = {
  from: '+15005550006',
  templates: {
    'due-reminder': 'Return {{title}} by Friday.',
    'due-rich': { contentSid: CONTENT },
  },
}
const send = async (
  message: Parameters<SmsProvider['send']>[0],
  opts: Parameters<typeof twilio>[0] = options,
) => {
  const { provider, stop } = await startProvider(twilio(opts), Sms)
  try {
    return await provider.send(message).catch((error: unknown) => error)
  } finally {
    await stop()
  }
}
const form = () => new URLSearchParams(calls[0]?.init.body as URLSearchParams)

describe('@temenosjs/twilio', () => {
  it('posts a form to the account, with basic auth, filling a text template', async () => {
    const result = await send({
      to: '+919876543210',
      template: 'due-reminder',
      variables: { title: 'Dune' },
    })
    expect(result).toEqual({ id: 'SM1' })
    expect(calls[0]?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`)
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.authorization).toBe(
      `Basic ${Buffer.from(`${SID}:tok_secret`).toString('base64')}`,
    )
    expect(headers['content-type']).toBe('application/x-www-form-urlencoded')
    expect(Object.fromEntries(form())).toEqual({
      To: '+919876543210',
      From: '+15005550006',
      Body: 'Return Dune by Friday.',
    })
  })

  it('sends a Content template with its variables as JSON, from a messaging service', async () => {
    await send(
      { to: '+919876543210', template: 'due-rich', variables: { '1': 'Dune' } },
      { templates: options.templates, messagingServiceSid: SERVICE },
    )
    expect(Object.fromEntries(form())).toEqual({
      To: '+919876543210',
      MessagingServiceSid: SERVICE,
      ContentSid: CONTENT,
      ContentVariables: '{"1":"Dune"}',
    })
  })

  it('treats an unlisted name that looks like a Content SID as one, and refuses other names', async () => {
    await send({ to: '+919876543210', template: CONTENT })
    expect(form().get('ContentSid')).toBe(CONTENT)
    calls.length = 0
    const refused = (await send({ to: '+919876543210', template: 'nope' })) as TwilioError
    expect(refused).toBeInstanceOf(TwilioError)
    expect(refused).toMatchObject({ retryable: false })
    expect(refused.message).toContain("no SMS template named 'nope'")
    expect(calls).toHaveLength(0)
  })

  it("throws Twilio's message and code; 429 and 5xx are retryable, 400 is not, and the token never appears", async () => {
    reply = () =>
      Response.json(
        { status: 400, message: "The 'To' number is not valid", code: 21211 },
        { status: 400 },
      )
    const bad = (await send({ to: '+1', template: 'due-reminder' })) as TwilioError
    expect(bad).toMatchObject({ status: 400, retryable: false, code: 21211 })
    expect(bad.message).toContain("The 'To' number is not valid")
    expect(bad.message).not.toContain('tok_secret')
    for (const status of [429, 500, 503]) {
      reply = () => Response.json({ status, message: 'later' }, { status })
      expect(await send({ to: '+919876543210', template: 'due-reminder' })).toMatchObject({
        status,
        retryable: true,
      })
    }
  })

  it('needs a sender', async () => {
    await expect(
      startProvider(twilio({ templates: {}, baseUrl: 'https://api.twilio.com' } as never), Sms),
    ).rejects.toThrow('did not provide Sms')
  })
})

smsContract('@temenosjs/twilio', async () => {
  const { provider, stop } = await startProvider(
    twilio({
      ...options,
      templates: { ...options.templates, 'due-reminder': 'Return {{title}}.' },
    }),
    Sms,
  )
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => Response.json({ status: 500, message: 'down' }, { status: 500 })
    },
  }
})
