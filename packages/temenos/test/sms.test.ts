import { describe, expect, it } from 'bun:test'
import { createApp, definePlugin, Sms, sms } from '../src'
import { maskPhone } from '../src/sms'
import { testApp } from '../src/testing'

const quiet = { logger: { level: 'silent' as const } }
const PHONE = '+919876543210'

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

describe('sms.send()', () => {
  it('passes the number, template and variables to the provider', async () => {
    const app = appWith(() =>
      sms.send({ to: PHONE, template: 'due-reminder', variables: { title: 'Emma' } }),
    )
    const t = testApp(app)
    expect(await run(app)).toBe('ok')
    expect(t.sms.sent).toEqual([
      { to: PHONE, template: 'due-reminder', variables: { title: 'Emma' } },
    ])
    await t.stop()
  })

  it('rejects a number that is not E.164, and a non-string variable', async () => {
    for (const to of ['9876543210', '+0123456789', '+91 98765 43210', '']) {
      const app = appWith(() => sms.send({ to, template: 't' }))
      expect(await run(app)).toContain('is not an E.164 phone number')
    }
    const app = appWith(() => sms.send({ to: PHONE, template: 't', variables: { n: 5 as never } }))
    expect(await run(app)).toContain("the variable 'n' must be a string")
  })

  it('with no provider it prints in development and fails in production', async () => {
    const app = appWith(() => sms.send({ to: PHONE, template: 't' }))
    expect(await run(app)).toBe('ok')
    const env = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      expect(await run(app)).toContain('needs a Sms provider')
    } finally {
      if (env === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = env
    }
  })
})

describe('sms.queue()', () => {
  it('queues one sms-send job with a 3-try policy; running it sends', async () => {
    const app = appWith(() =>
      sms.queue({ to: PHONE, template: 'otp', variables: { code: '123456' } }),
    )
    const t = testApp(app)
    await run(app)
    expect(t.sms.sent).toHaveLength(0)
    const [queued] = t.queue.scheduled('sms-send')
    expect(queued?.options?.retry).toEqual({ attempts: 3, backoff: 'exponential', delay: 30 })
    await t.queue.run('sms-send')
    expect(t.sms.sent).toEqual([{ to: PHONE, template: 'otp', variables: { code: '123456' } }])
    await t.stop()
  })

  it('without a queue plugin it still sends, from memory', async () => {
    const sent: unknown[] = []
    const fake = definePlugin({
      name: 'fake-sms',
      provides: Sms,
      setup: ({ provide }) => provide(Sms, { send: async (m) => void sent.push(m) as undefined }),
    })()
    const app = createApp(quiet)
      .use(fake)
      .get('/run', async () => {
        await sms.queue({ to: PHONE, template: 'otp' })
        return 'ok'
      })
    await run(app)
    await Bun.sleep(50)
    expect(sent).toHaveLength(1)
  })
})

describe('maskPhone()', () => {
  it('keeps the country code and the last four digits', () => {
    expect(maskPhone(PHONE)).toBe('+91••••••3210')
    expect(maskPhone('+1234')).toBe('••••')
  })
})
