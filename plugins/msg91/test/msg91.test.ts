import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { createApp, Sms, sms } from 'temenos'
import { smsContract, startProvider } from 'temenos/testing/contracts'
import { Msg91Error, msg91 } from '../src'

const quiet = { logger: { level: 'silent' as const } }
const calls: { url: string; init: RequestInit }[] = []
let reply: () => Response = () => Response.json({ type: 'success', message: 'req_1' })
let spy: ReturnType<typeof spyOn>

beforeAll(() => {
  process.env.MSG91_AUTH_KEY = 'key_test'
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return reply()
  }) as never)
})
afterAll(() => spy.mockRestore())
afterEach(() => {
  calls.length = 0
  reply = () => Response.json({ type: 'success', message: 'req_1' })
})

const send = async (message: Parameters<typeof sms.send>[0]) => {
  let outcome: unknown
  const app = createApp(quiet)
    .use(msg91({ templates: { 'due-reminder': 'tpl_123' } }))
    .get('/run', async () => {
      try {
        outcome = await sms.send(message)
      } catch (error) {
        outcome = error
      }
      return 'ok'
    })
  await app.handle(new Request('http://localhost/run'))
  return outcome
}

describe('@temenosjs/msg91', () => {
  it('posts a flow with the mapped template id, the number without +, and the variables', async () => {
    const result = await send({
      to: '+919876543210',
      template: 'due-reminder',
      variables: { VAR1: 'Emma' },
    })
    expect(result).toEqual({ id: 'req_1' })
    const [call] = calls
    expect(call?.url).toBe('https://control.msg91.com/api/v5/flow')
    expect(((call?.init.headers ?? {}) as Record<string, string>).authkey).toBe('key_test')
    expect(JSON.parse(call?.init.body as string)).toEqual({
      template_id: 'tpl_123',
      recipients: [{ mobiles: '919876543210', VAR1: 'Emma' }],
    })
  })

  it('sends an unmapped template name as the id itself', async () => {
    await send({ to: '+919876543210', template: 'raw_id' })
    expect(JSON.parse(calls[0]?.init.body as string).template_id).toBe('raw_id')
  })

  it('throws on an error answer, even a 200, and marks 429 and 5xx retryable', async () => {
    reply = () => Response.json({ type: 'error', message: 'Template not found' })
    const refused = (await send({ to: '+919876543210', template: 'x' })) as Msg91Error
    expect(refused).toBeInstanceOf(Msg91Error)
    expect(refused).toMatchObject({ status: 200, retryable: false })
    expect(refused.message).toContain('Template not found')

    reply = () => Response.json({ message: 'busy' }, { status: 503 })
    expect(await send({ to: '+919876543210', template: 'x' })).toMatchObject({
      status: 503,
      retryable: true,
    })
  })
})

smsContract('@temenosjs/msg91', async () => {
  const { provider, stop } = await startProvider(
    msg91({ templates: { 'due-reminder': 'tpl_123' } }),
    Sms,
  )
  return {
    provider,
    stop,
    failNext: () => {
      reply = () => Response.json({ message: 'down' }, { status: 500 })
    },
  }
})
