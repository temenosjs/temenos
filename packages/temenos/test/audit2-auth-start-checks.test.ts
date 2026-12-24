import { afterEach, describe, expect, it } from 'bun:test'
import { createApp } from '../src'
import { checkServiceSecret } from '../src/services/registry'

const NAMES = [
  'NODE_ENV',
  'SERVICE_SECRET',
  'SERVICE_SECRET_PREVIOUS',
  'SERVICE_NAME',
  'METRICS_TOKEN',
]
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]))
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

const GOOD = 'kJ8s2Lq0Zx7Vb3Nn5Mm1Pp9Rr4Tt6Yy8Uu0Ww2Ee'

describe('a service of a system in production', () => {
  it('does not start without the system secret, and says how to make one', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.SERVICE_SECRET
    expect(() => checkServiceSecret('loans')).toThrow(/SERVICE_SECRET is not set.*openssl rand/s)
    process.env.SERVICE_SECRET = ''
    expect(() => checkServiceSecret('loans')).toThrow(/SERVICE_SECRET is not set/)
    process.env.SERVICE_SECRET = '   '
    expect(() => checkServiceSecret('loans')).toThrow(/SERVICE_SECRET is not set/)
  })

  it('does not start with a short secret, or one that is plainly not random', () => {
    process.env.NODE_ENV = 'production'
    process.env.SERVICE_SECRET = 'changeme'
    expect(() => checkServiceSecret('loans')).toThrow(/at least 32 characters/)
    process.env.SERVICE_SECRET = '0'.repeat(32)
    expect(() => checkServiceSecret('loans')).toThrow(/not a random value/)
    process.env.SERVICE_SECRET = 'abcabcabcabcabcabcabcabcabcabcabcabc'
    expect(() => checkServiceSecret('loans')).toThrow(/not a random value/)
    process.env.SERVICE_SECRET = GOOD
    process.env.SERVICE_SECRET_PREVIOUS = '1'.repeat(40)
    expect(() => checkServiceSecret('loans')).toThrow(/not a random value/)
  })

  it('starts with a random secret: base64 and hex ones pass', () => {
    process.env.NODE_ENV = 'production'
    for (const secret of [
      GOOD,
      '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    ]) {
      process.env.SERVICE_SECRET = secret
      expect(() => checkServiceSecret('loans')).not.toThrow()
    }
  })

  it('is refused when the app starts to listen, not on the first call', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.SERVICE_SECRET
    const app = createApp({ logger: { level: 'silent' }, service: { name: 'loans' } })
    let server: { stop?: (force?: boolean) => unknown } | undefined
    expect(() => {
      server = app.listen(0) as never
    }).toThrow(/SERVICE_SECRET is not set/)
    server?.stop?.(true)
  })

  it('leaves an app that is no service of a system alone, and every app outside production', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.SERVICE_SECRET
    expect(() => checkServiceSecret(undefined)).not.toThrow()
    process.env.NODE_ENV = 'development'
    expect(() => checkServiceSecret('loans')).not.toThrow()
    process.env.SERVICE_SECRET = 'changeme'
    expect(() => checkServiceSecret('loans')).not.toThrow()
  })
})

describe('the token of an operations route', () => {
  it('is refused at start when METRICS_TOKEN is shorter than the minimum', () => {
    process.env.METRICS_TOKEN = 'abc'
    expect(() => createApp({ logger: { level: 'silent' }, ops: { metrics: true } })).toThrow(
      /METRICS_TOKEN must be at least 8 characters.*openssl rand/s,
    )
  })

  it('is taken from METRICS_TOKEN when long enough, and not looked at with metrics off', async () => {
    process.env.METRICS_TOKEN = 'a-long-metrics-token-0123456789'
    const app = createApp({ logger: { level: 'silent' }, ops: { metrics: true } })
    expect((await app.handle(new Request('http://localhost/metrics'))).status).toBe(401)
    const ok = await app.handle(
      new Request('http://localhost/metrics', {
        headers: { authorization: 'Bearer a-long-metrics-token-0123456789' },
      }),
    )
    expect(ok.status).toBe(200)
    process.env.METRICS_TOKEN = 'abc'
    expect(() => createApp({ logger: { level: 'silent' } })).not.toThrow()
  })

  it('keeps refusing a short token given as an option', () => {
    delete process.env.METRICS_TOKEN
    expect(() =>
      createApp({ logger: { level: 'silent' }, ops: { metrics: { token: 'abc' } } }),
    ).toThrow(/at least 8 characters/)
  })
})
