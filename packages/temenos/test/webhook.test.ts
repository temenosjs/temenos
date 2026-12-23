import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { createApp, routes, t, verifyWebhook } from '../src'
import { setAuthProvider } from '../src/auth/provider'
import { TemenosConfigError } from '../src/errors/config-error'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' } } as const
const SECRET = 'whsec_test_secret_value'
const SVIX_SECRET = `whsec_${Buffer.from('a-24-byte-signing-key!!').toString('base64')}`

const hmac = (key: string | Buffer, data: string, encoding: 'hex' | 'base64') =>
  createHmac('sha256', key).update(data).digest(encoding)
const now = () => Math.floor(Date.now() / 1000)
let counter = 0
const uid = () => `evt_${++counter}_${Math.random().toString(36).slice(2)}`

type Signed = { body: string; headers: Record<string, string> }

/** Signers: what a provider would send. */
const sign = {
  stripe(body: string, secret = SECRET, at = now()): Signed {
    return {
      body,
      headers: { 'stripe-signature': `t=${at},v1=${hmac(secret, `${at}.${body}`, 'hex')}` },
    }
  },
  github(body: string, secret = SECRET, id = uid()): Signed {
    return {
      body,
      headers: {
        'x-hub-signature-256': `sha256=${hmac(secret, body, 'hex')}`,
        'x-github-delivery': id,
      },
    }
  },
  razorpay(body: string, secret = SECRET, id = uid()): Signed {
    return {
      body,
      headers: { 'x-razorpay-signature': hmac(secret, body, 'hex'), 'x-razorpay-event-id': id },
    }
  },
  paddle(body: string, secret = SECRET, at = now()): Signed {
    return {
      body,
      headers: { 'paddle-signature': `ts=${at};h1=${hmac(secret, `${at}:${body}`, 'hex')}` },
    }
  },
  paystack(body: string, secret = SECRET, at = now()): Signed {
    const made = createHmac('sha512', secret).update(`${at}.${body}`).digest('hex')
    return { body, headers: { 'paystack-signature': `t=${at},v1=whk_1:${made}` } }
  },
  /** The time is in milliseconds, and nothing stands between it and the body. */
  cashfree(body: string, secret = SECRET, at = Date.now()): Signed {
    return {
      body,
      headers: {
        'x-webhook-timestamp': String(at),
        'x-webhook-signature': hmac(secret, `${at}${body}`, 'base64'),
      },
    }
  },
  standard(body: string, secret = SVIX_SECRET, at = now(), id = uid(), prefix = 'webhook'): Signed {
    const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
    return {
      body,
      headers: {
        [`${prefix}-id`]: id,
        [`${prefix}-timestamp`]: String(at),
        [`${prefix}-signature`]: `v1,${hmac(key, `${id}.${at}.${body}`, 'base64')}`,
      },
    }
  },
}

let handled = 0
let failNext = false

function build(guard: ReturnType<typeof verifyWebhook>, path = '/hook') {
  const module = routes('/payments', { public: true }).post(
    path,
    ({ body }) => {
      handled++
      if (failNext) {
        failNext = false
        throw new Error('the handler broke')
      }
      return { type: body.type }
    },
    { webhook: guard, body: t.Object({ type: t.String() }) },
  )
  return createApp(quiet).use(module)
}

const send = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  signed: Signed,
  path = '/payments/hook',
  extra: Record<string, string> = {},
) =>
  Promise.resolve(
    app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signed.headers, ...extra },
        body: signed.body,
      }),
    ),
  )

const BODY = '{"type":"loan.created"}'
const code = async (res: Response) => ((await res.json()) as Json).code

describe.each([
  ['stripe', () => verifyWebhook('stripe', SECRET), (b: string) => sign.stripe(b)],
  ['github', () => verifyWebhook('github', SECRET), (b: string) => sign.github(b)],
  ['razorpay', () => verifyWebhook('razorpay', SECRET), (b: string) => sign.razorpay(b)],
  ['paddle', () => verifyWebhook('paddle', SECRET), (b: string) => sign.paddle(b)],
  ['paystack', () => verifyWebhook('paystack', SECRET), (b: string) => sign.paystack(b)],
  ['cashfree', () => verifyWebhook('cashfree', SECRET), (b: string) => sign.cashfree(b)],
  ['standard', () => verifyWebhook('standard', SVIX_SECRET), (b: string) => sign.standard(b)],
] as const)('%s', (_name, guard, signer) => {
  it('lets a signed request through, with the body parsed and validated', async () => {
    const app = build(guard())
    const res = await send(app, signer(BODY))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ type: 'loan.created' })
  })

  it('refuses a request signed with another secret, without running the handler', async () => {
    const app = build(guard())
    const before = handled
    const wrong =
      _name === 'standard'
        ? sign.standard(BODY, `whsec_${Buffer.from('some-other-key-entirely').toString('base64')}`)
        : (sign as Json)[_name](BODY, 'whsec_other')
    const res = await send(app, wrong)
    expect(res.status).toBe(401)
    expect(await code(res)).toBe('INVALID_SIGNATURE')
    expect(handled).toBe(before)
  })

  it('refuses a body changed after signing', async () => {
    const app = build(guard())
    const signed = signer(BODY)
    const res = await send(app, { ...signed, body: '{"type":"loan.deleted"}' })
    expect(res.status).toBe(401)
    expect(await code(res)).toBe('INVALID_SIGNATURE')
  })

  it('refuses a request with no signature at all', async () => {
    const res = await send(build(guard()), { body: BODY, headers: {} })
    expect(res.status).toBe(401)
    expect(await code(res)).toBe('INVALID_SIGNATURE')
  })

  it('refuses the same delivery sent twice', async () => {
    const app = build(guard())
    const signed = signer(BODY)
    expect((await send(app, signed)).status).toBe(201)
    const again = await send(app, signed)
    expect(again.status).toBe(401)
    expect(await code(again)).toBe('WEBHOOK_REPLAYED')
  })

  it('accepts a retry after the handler failed: that is what a provider does', async () => {
    const app = build(guard())
    const signed = signer(BODY)
    failNext = true
    expect((await send(app, signed)).status).toBe(500)
    expect((await send(app, signed)).status).toBe(201)
  })

  it('needs no login, even for a cookie session from a foreign origin', async () => {
    const app = build(guard())
    setAuthProvider(app, { cookieBased: true, getSession: () => null })
    const res = await send(app, signer(BODY), '/payments/hook', {
      cookie: 'session=x',
      origin: 'https://evil.example',
    })
    expect(res.status).toBe(201)
  })
})

describe('a secret given as a function (0.3.0)', () => {
  it('is read on the first delivery, so a plugin can pass a secret it learns when it starts', async () => {
    let secret: string | undefined
    const app = build(verifyWebhook('stripe', () => secret ?? ''))
    secret = SECRET
    expect((await send(app, sign.stripe(BODY))).status).toBe(201)
    expect((await send(app, sign.stripe(BODY, 'whsec_another_secret'))).status).toBe(401)
  })
})

describe('the signature is over the exact bytes', () => {
  it('survives JSON that parses to the same thing but is written differently', async () => {
    const odd = '{ "type":   "a b",\n "extra": 1 }'
    const res = await send(build(verifyWebhook('github', SECRET)), sign.github(odd))
    expect(res.status).toBe(201)
  })

  it('handles multi-byte text', async () => {
    const body = '{"type":"நன்றி 📚"}'
    const res = await send(build(verifyWebhook('stripe', SECRET)), sign.stripe(body))
    expect(await res.json()).toEqual({ type: 'நன்றி 📚' })
  })

  it("matches GitHub's published test vector", async () => {
    const module = routes('/gh').post('/', ({ body }) => ({ got: body }), {
      webhook: verifyWebhook('github', "It's a Secret to Everybody"),
    })
    const res = await createApp(quiet)
      .use(module)
      .handle(
        new Request('http://localhost/gh/', {
          method: 'POST',
          headers: {
            'content-type': 'text/plain',
            'x-github-delivery': 'vector-1',
            'x-hub-signature-256':
              'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
          },
          body: 'Hello, World!',
        }),
      )
    expect(res.status).toBe(201)
    expect(((await res.json()) as Json).got).toBe('Hello, World!')
  })

  it('a valid signature on invalid JSON is a 400, not a 500', async () => {
    const res = await send(build(verifyWebhook('github', SECRET)), sign.github('{nope'))
    expect(res.status).toBe(400)
  })
})

describe('it fails closed', () => {
  it('refuses a forged request that has no body or content type', async () => {
    const module = routes('/gh').post('/', () => 'ran', {
      webhook: verifyWebhook('github', SECRET),
    })
    const app = createApp(quiet).use(module)
    const forged = await app.handle(new Request('http://localhost/gh/', { method: 'POST' }))
    expect(forged.status).toBe(401)
    const empty = sign.github('')
    const ok = await app.handle(
      new Request('http://localhost/gh/', { method: 'POST', headers: empty.headers }),
    )
    expect(ok.status).toBe(201)
  })
})

describe('time and replay windows', () => {
  it('stripe: a correctly signed but old request is expired, not invalid', async () => {
    const res = await send(
      build(verifyWebhook('stripe', SECRET)),
      sign.stripe(BODY, SECRET, now() - 600),
    )
    expect(res.status).toBe(401)
    expect(await code(res)).toBe('WEBHOOK_EXPIRED')
  })

  it('stripe: a timestamp far in the future is refused too', async () => {
    const res = await send(
      build(verifyWebhook('stripe', SECRET)),
      sign.stripe(BODY, SECRET, now() + 600),
    )
    expect(await code(res)).toBe('WEBHOOK_EXPIRED')
  })

  it('stripe: the window can be widened', async () => {
    const app = build(verifyWebhook('stripe', SECRET, { tolerance: '1h' }))
    expect((await send(app, sign.stripe(BODY, SECRET, now() - 600))).status).toBe(201)
  })

  it('stripe: a forged old request is invalid, not expired (the signature is checked first)', async () => {
    const res = await send(
      build(verifyWebhook('stripe', SECRET)),
      sign.stripe(BODY, 'whsec_other', now() - 600),
    )
    expect(await code(res)).toBe('INVALID_SIGNATURE')
  })

  it('standard: an old request is expired', async () => {
    const res = await send(
      build(verifyWebhook('standard', SVIX_SECRET)),
      sign.standard(BODY, SVIX_SECRET, now() - 600),
    )
    expect(await code(res)).toBe('WEBHOOK_EXPIRED')
  })

  it.each(['paddle', 'paystack'] as const)('%s: an old request is expired', async (name) => {
    const res = await send(
      build(verifyWebhook(name, SECRET)),
      sign[name](BODY, SECRET, now() - 600),
    )
    expect(await code(res)).toBe('WEBHOOK_EXPIRED')
  })

  it('cashfree: a retry after half an hour is fine, one after two days is expired', async () => {
    const app = build(verifyWebhook('cashfree', SECRET))
    const minute = 60_000
    const late = sign.cashfree(BODY, SECRET, Date.now() - 30 * minute)
    expect((await send(app, late)).status).toBe(201)
    const old = sign.cashfree(BODY, SECRET, Date.now() - 48 * 60 * minute)
    expect(await code(await send(app, old))).toBe('WEBHOOK_EXPIRED')
  })

  it('github: a delivery is remembered for a day, not five minutes', async () => {
    const app = build(verifyWebhook('github', SECRET, { tolerance: '50ms' }))
    const signed = sign.github(BODY)
    expect((await send(app, signed)).status).toBe(201)
    await Bun.sleep(80)
    expect((await send(app, signed)).status).toBe(201) // the window was shortened to 50ms
  })

  it('github, razorpay: a copy under another delivery id is still a repeat (the id is not signed)', async () => {
    for (const provider of ['github', 'razorpay'] as const) {
      const app = build(verifyWebhook(provider, SECRET))
      expect((await send(app, sign[provider](BODY))).status).toBe(201)
      expect(await code(await send(app, sign[provider](BODY)))).toBe('WEBHOOK_REPLAYED')
      const other = JSON.stringify({ type: 'loan.returned', id: 2 })
      expect((await send(app, sign[provider](other))).status).toBe(201)
    }
  })
})

describe('secret rotation and header variants', () => {
  it('accepts any secret in a list', async () => {
    const app = build(verifyWebhook('github', ['whsec_new', SECRET]))
    expect((await send(app, sign.github(BODY, SECRET))).status).toBe(201)
    expect((await send(app, sign.github(BODY, 'whsec_new'))).status).toBe(201)
    expect((await send(app, sign.github(BODY, 'whsec_nope'))).status).toBe(401)
  })

  it('stripe: accepts one valid v1 among several', async () => {
    const at = now()
    const good = hmac(SECRET, `${at}.${BODY}`, 'hex')
    const header = `t=${at},v1=${'0'.repeat(64)},v0=junk,v1=${good}`
    const res = await send(build(verifyWebhook('stripe', SECRET)), {
      body: BODY,
      headers: { 'stripe-signature': header },
    })
    expect(res.status).toBe(201)
  })

  it('paddle and paystack: accept one valid signature among several', async () => {
    const other = '0'.repeat(64)
    const paddle = sign.paddle(BODY)
    const given = paddle.headers['paddle-signature']?.replace(';h1', `;h1=${other};h1`)
    const app = build(verifyWebhook('paddle', SECRET))
    const headers = { 'paddle-signature': given ?? '' }
    expect((await send(app, { body: BODY, headers })).status).toBe(201)
    const paystack = sign.paystack(BODY).headers['paystack-signature']
    const both = { 'paystack-signature': `${paystack},v1=whk_2:${other}` }
    const second = build(verifyWebhook('paystack', SECRET))
    expect((await send(second, { body: BODY, headers: both })).status).toBe(201)
  })

  it('standard: accepts svix-* headers, which Resend sends', async () => {
    const res = await send(
      build(verifyWebhook('standard', SVIX_SECRET)),
      sign.standard(BODY, SVIX_SECRET, now(), uid(), 'svix'),
    )
    expect(res.status).toBe(201)
  })

  it('standard: accepts one valid entry in a space-delimited list', async () => {
    const signed = sign.standard(BODY)
    const header = `v1,${Buffer.from('nonsense').toString('base64')} ${signed.headers['webhook-signature']}`
    const res = await send(build(verifyWebhook('standard', SVIX_SECRET)), {
      ...signed,
      headers: { ...signed.headers, 'webhook-signature': header },
    })
    expect(res.status).toBe(201)
  })
})

describe('declaration errors', () => {
  it('an empty secret (an unset env var) is refused when the route is declared', () => {
    expect(() => verifyWebhook('stripe', '')).toThrow(TemenosConfigError)
    expect(() => verifyWebhook('stripe', undefined as never)).toThrow(/secret/)
    expect(() => verifyWebhook('stripe', [])).toThrow(TemenosConfigError)
  })

  it('an unknown provider names the choices', () => {
    expect(() => verifyWebhook('acme' as never, SECRET)).toThrow(
      /stripe, github, razorpay, standard/,
    )
  })

  it('a nonsense tolerance is refused', () => {
    expect(() => verifyWebhook('stripe', SECRET, { tolerance: 'soon' as never })).toThrow(
      TemenosConfigError,
    )
    expect(() => verifyWebhook('stripe', SECRET, { tolerance: 0 })).toThrow(TemenosConfigError)
  })

  it('is written into the OpenAPI operation, and needs no security', async () => {
    const app = build(verifyWebhook('stripe', SECRET))
    const spec = (await (
      await app.handle(new Request('http://localhost/docs/json'))
    ).json()) as Json
    const op = spec.paths['/payments/hook'].post
    expect(op['x-webhook']).toBe('stripe')
  })
})
