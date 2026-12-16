// MICROSERVICES §7, M5 (ADR-116): fields marked encrypt: true travel encrypted; fields marked
// pii, secret or encrypt are redacted in logs and dead-letter views.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { Broker, createApp, emit, event, logger, on, t } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { redactPayload } from '../src/events/secure'
import { memoryBroker, testApp } from '../src/testing'

const KEY = Buffer.alloc(32, 7).toString('base64')
const OTHER = Buffer.alloc(32, 9).toString('base64')

const MemberJoined = event(
  'members.member-joined',
  t.Object({
    memberId: t.String(),
    email: t.String({ encrypt: true }),
    address: t.Object({ city: t.String(), street: t.String({ encrypt: true }) }),
    phone: t.String({ pii: true }),
  }),
  { version: 1 },
)
const data = {
  memberId: 'm-1',
  email: 'ada@example.com',
  address: { city: 'Leeds', street: '1 Library Lane' },
  phone: '+441234567890',
}

const saved = {
  key: process.env.MESSAGE_ENCRYPTION_KEY,
  previous: process.env.MESSAGE_ENCRYPTION_KEYS_PREVIOUS,
}
beforeEach(() => {
  process.env.MESSAGE_ENCRYPTION_KEY = KEY
  delete process.env.MESSAGE_ENCRYPTION_KEYS_PREVIOUS
})
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  for (const [name, value] of [
    ['MESSAGE_ENCRYPTION_KEY', saved.key],
    ['MESSAGE_ENCRYPTION_KEYS_PREVIOUS', saved.previous],
  ] as const) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

function system() {
  const broker = memoryBroker()
  const seen: unknown[] = []
  const members = testApp(
    createApp({ service: { name: 'members' }, logger: { level: 'silent' } }).post('/join', () => {
      emit(MemberJoined, data)
      return 'ok'
    }),
    { overrides: [[Broker, broker]] },
  )
  const mail = testApp(
    createApp({ service: { name: 'mail' }, logger: { level: 'silent' } }).use(
      on(MemberJoined, async function welcome(member) {
        seen.push(member)
      }),
    ),
    { overrides: [[Broker, broker]] },
  )
  stops.push(
    () => members.stop(),
    () => mail.stop(),
  )
  const run = async () => {
    await mail.ready()
    await members.request('/join', { method: 'POST' })
    for (let i = 0; i < 3; i++) {
      await members.events.flush()
      await broker.settle()
      await mail.events.flush()
    }
  }
  return { broker, seen, run, members }
}

describe('encrypt: true fields', () => {
  it('cross the broker encrypted, and the consumer gets them in clear', async () => {
    const s = system()
    await s.run()
    const [message] = s.broker.published()
    const payload = message?.payload as typeof data
    expect(payload.memberId).toBe('m-1')
    expect(payload.email).toMatch(/^v2:/)
    expect(payload.address.city).toBe('Leeds')
    expect(payload.address.street).toMatch(/^v2:/)
    expect(JSON.stringify(message)).not.toContain('ada@example.com')
    expect(s.seen).toEqual([data])
  })

  it('a consumer without the key sends the message to the dead-letter queue', async () => {
    const s = system()
    const publish = s.broker.publish.bind(s.broker)
    s.broker.publish = async (message) => {
      process.env.MESSAGE_ENCRYPTION_KEY = OTHER // the consumer has another key
      return publish(message)
    }
    await s.run()
    expect(s.seen).toEqual([])
    const [letter] = await s.broker.deadLetters.list()
    expect(letter?.reason).toMatch(/could not decrypt/)
  })

  it('a rotated key still reads messages of the previous one', async () => {
    const s = system()
    const publish = s.broker.publish.bind(s.broker)
    s.broker.publish = async (message) => {
      process.env.MESSAGE_ENCRYPTION_KEY = OTHER
      process.env.MESSAGE_ENCRYPTION_KEYS_PREVIOUS = KEY
      return publish(message)
    }
    await s.run()
    expect(s.seen).toEqual([data])
  })

  it('needs the key to emit, and only string fields can be encrypted', async () => {
    delete process.env.MESSAGE_ENCRYPTION_KEY
    const s = system()
    const response = await s.members.request('/join', { method: 'POST' })
    expect(response.status).toBe(500)
    expect(() =>
      event('members.x', t.Object({ age: t.Integer({ encrypt: true }) }), { version: 1 }),
    ).toThrow(TemenosConfigError)
  })
})

describe('pii in messages', () => {
  let spy: ReturnType<typeof spyOn>
  beforeAll(() => {
    spy = spyOn(process.stdout, 'write').mockImplementation(() => true)
  })
  afterAll(() => spy.mockRestore())

  it('dead-letter views replace fields marked pii, secret or encrypt', () => {
    expect(redactPayload(MemberJoined.schema, data)).toEqual({
      memberId: 'm-1',
      email: '[REDACTED]',
      address: { city: 'Leeds', street: '[REDACTED]' },
      phone: '[REDACTED]',
    })
  })

  it('logs redact them wherever the payload is logged', async () => {
    spy.mockClear()
    const app = createApp({ logger: { level: 'info' } }).get('/log', () => {
      logger.info('member joined', { member: data })
      return 'ok'
    })
    await app.handle(new Request('http://localhost/log'))
    await Bun.sleep(10)
    const line = spy.mock.calls
      .map((c: unknown[]) => JSON.parse(String(c[0])))
      .find((l: { msg?: string }) => l.msg === 'member joined')
    expect(line.member).toEqual({
      memberId: 'm-1',
      email: '[REDACTED]',
      address: { city: 'Leeds', street: '[REDACTED]' },
      phone: '[REDACTED]',
    })
  })
})
