// MICROSERVICES §7, M5 (ADR-116): the acting user travels with a message, signed.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Broker, createApp, currentUser, emit, event, on, t } from '../src'
import { MESSAGE_USER_HEADER } from '../src/services/token'
import { memoryBroker, testApp } from '../src/testing'

const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 1 })

const saved = process.env.SERVICE_SECRET
beforeEach(() => {
  process.env.SERVICE_SECRET = 'one-long-random-secret-shared-by-the-system'
})
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  if (saved === undefined) delete process.env.SERVICE_SECRET
  else process.env.SERVICE_SECRET = saved
})

function system() {
  const broker = memoryBroker()
  const seen: unknown[] = []
  const loans = testApp(
    createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).post('/loans', () => {
      emit(LoanOpened, { loanId: 'l-1' })
      return 'ok'
    }),
    { overrides: [[Broker, broker]] },
  )
  const notifications = testApp(
    createApp({ service: { name: 'notifications' }, logger: { level: 'silent' } }).use(
      on(LoanOpened, async function remember() {
        seen.push(currentUser())
      }),
    ),
    { overrides: [[Broker, broker]] },
  )
  stops.push(
    () => loans.stop(),
    () => notifications.stop(),
  )
  const run = async () => {
    await notifications.ready()
    await loans.request('/loans', {
      method: 'POST',
      user: { id: 'm-1', role: 'librarian', branch: 'north' } as never,
    })
    for (let i = 0; i < 3; i++) {
      await loans.events.flush()
      await broker.settle()
      await notifications.events.flush()
    }
  }
  return { broker, seen, run }
}

describe('the acting user of a message', () => {
  it('reaches the consumer whole, roles included, when the system has a secret', async () => {
    const s = system()
    await s.run()
    expect(s.seen).toEqual([{ id: 'm-1', role: 'librarian', branch: 'north' }])
    const [message] = s.broker.published('loans.loan-opened.v1')
    expect(message?.actor).toBe('m-1')
    expect(typeof message?.headers[MESSAGE_USER_HEADER]).toBe('string')
  })

  it('is only the id without a secret', async () => {
    delete process.env.SERVICE_SECRET
    const s = system()
    await s.run()
    expect(s.seen).toEqual([{ id: 'm-1' }])
    expect(s.broker.published()[0]?.headers[MESSAGE_USER_HEADER]).toBeUndefined()
  })

  it('does not run when the claim was changed or signed with another secret (ADR-197)', async () => {
    const s = system()
    const publish = s.broker.publish.bind(s.broker)
    s.broker.publish = async (message) => {
      const [body, signature] = String(message.headers[MESSAGE_USER_HEADER]).split('.')
      const forged = Buffer.from(
        JSON.stringify({
          ...JSON.parse(Buffer.from(body as string, 'base64url').toString()),
          role: 'admin',
        }),
      ).toString('base64url')
      return publish({
        ...message,
        headers: { ...message.headers, [MESSAGE_USER_HEADER]: `${forged}.${signature}` },
      })
    }
    await s.run()
    expect(s.seen).toEqual([])
  })

  it('does not run when someone who can write to the broker names a user without a signature', async () => {
    const s = system()
    const publish = s.broker.publish.bind(s.broker)
    s.broker.publish = async (message) => {
      const { [MESSAGE_USER_HEADER]: _signed, ...headers } = message.headers
      return publish({ ...message, actor: 'the-owner', headers })
    }
    await s.run()
    expect(s.seen).toEqual([])
  })
})
