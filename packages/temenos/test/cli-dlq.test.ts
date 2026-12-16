import { afterAll, describe, expect, it } from 'bun:test'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

/** An app whose broker holds one dead letter of `notifications` (seeded when the app loads). */
const APP = `import { Broker, createApp, definePlugin } from 'temenos'
import { memoryBroker } from 'temenos/testing'

const broker = memoryBroker()
const subscription = await broker.subscribe(
  { topic: 'loans.loan-opened.v1', group: 'notifications', prefetch: 1 },
  async () => ({ type: 'dead', reason: 'sendLoanNotice: no such member' }),
)
await broker.publish({
  id: 'msg-1',
  topic: 'loans.loan-opened.v1',
  type: 'loans.loan-opened',
  version: 1,
  occurredAt: '2026-12-16T10:00:00.000Z',
  source: 'loans',
  requestId: 'req-7',
  actor: 'm1',
  headers: {},
  payload: { loanId: 'l-1' },
})
await broker.settle()
await subscription.close()

const fakeBroker = definePlugin({
  name: 'fake-broker',
  provides: Broker,
  setup: ({ provide }) => provide(Broker, broker),
})

export const app = createApp({ service: { name: 'notifications' } }).use(fakeBroker())
`

describe('tmn dlq', () => {
  it('lists, shows, retries and discards dead letters through the app broker', async () => {
    const dir = await scaffold('dlq', ['--database', 'none', '--auth', 'none', '--queue', 'none'])
    await writeFile(join(dir, 'src/app.ts'), APP)
    const run = async (...args: string[]) =>
      JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json

    const list = await run('dlq', 'list')
    expect(list.ok).toBe(true)
    expect(list.data.total).toBe(1)
    const [letter] = list.data.letters
    expect(letter).toMatchObject({
      id: 'notifications:msg-1',
      group: 'notifications',
      attempts: 1,
      reason: 'sendLoanNotice: no such member',
    })
    expect((await run('dlq', 'list', '--group', 'billing')).data.total).toBe(0)

    const shown = await run('dlq', 'show', letter.id)
    expect(shown.data.letter.message.payload).toEqual({ loanId: 'l-1' })

    const plain = await tmn(['dlq', 'show', letter.id], { cwd: dir })
    expect(plain.out).toContain('request   req-7')
    expect(plain.out).toContain('reason    sendLoanNotice: no such member')

    expect((await run('dlq', 'retry', letter.id)).data).toMatchObject({ action: 'retry' })
    const refused = await run('dlq', 'discard', letter.id)
    expect(refused.error.code).toBe('CONFIRM')
    expect((await run('dlq', 'discard', letter.id, '--yes')).data).toMatchObject({
      action: 'discard',
    })
    expect((await run('dlq', 'show', 'nope')).error.code).toBe('NOT_FOUND')
    expect((await run('dlq', 'oops')).error.code).toBe('USAGE')
  })

  it('says so when the app has no broker', async () => {
    const dir = await scaffold('dlq-none', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    const answer = JSON.parse((await tmn(['dlq', 'list', '--json'], { cwd: dir })).out) as Json
    expect(answer.error.code).toBe('NO_BROKER')
  })
})
