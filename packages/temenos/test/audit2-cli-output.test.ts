import { afterAll, describe, expect, it } from 'bun:test'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { plain, plainLine, stored } from '../src/cli/ui'
import { GENERATED, scaffold, tmn } from './helpers/scaffold'

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

// biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for control characters
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/

describe('stored text is printed as text', () => {
  it('plain() turns controls, escape sequences and direction marks into a visible mark', () => {
    const cases = [
      'a\x1b[2Jb',
      'a\x1b]0;title\x07b',
      'a\x1b]8;;http://library.example/\x07link\x1b]8;;\x07b',
      'a\x9b31mb',
      'a\x9d0;title\x9cb',
      'a\u202egnp.exe',
      'a\u2066b\u2069c',
      'a\u200fb',
      'a\rb',
      'a\x00b\x7fc',
    ]
    for (const text of cases) {
      expect(plain(text)).not.toMatch(UNSAFE)
      expect(plain(text)).toContain('\ufffd')
    }
    expect(plain('fine: tab\tand\nnewline, ünïcödé 📚')).toBe('fine: tab\tand\nnewline, ünïcödé 📚')
    expect(plainLine('one\ntwo\tthree')).toBe('one two three')
  })

  it('stored`` cleans every value and keeps its own text', () => {
    expect(stored`id  ${'x\x1b[1A'} from ${'loans\u202e'} (${3})`).toBe(
      'id  x\ufffd[1A from loans\ufffd (3)',
    )
  })

  it('tmn dlq prints ids, sources and request ids of a message cleaned', async () => {
    const dir = await scaffold('audit2-dlq', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    await writeFile(
      join(dir, 'src/app.ts'),
      `import { Broker, createApp, definePlugin } from 'temenos'
import { memoryBroker } from 'temenos/testing'

const broker = memoryBroker()
const subscription = await broker.subscribe(
  { topic: 'loans.loan-opened.v1', group: 'notifications', prefetch: 1 },
  async () => ({ type: 'dead', reason: 'no such member \\x1b[2J' }),
)
await broker.publish({
  id: 'msg-1\\x1b[1A\\x1b[2K',
  topic: 'loans.loan-opened.v1',
  type: 'loans.loan-opened',
  version: 1,
  occurredAt: '2026-12-16T10:00:00.000Z',
  source: 'loans\\x1b]8;;http://library.example/\\x07shelf\\x1b]8;;\\x07 \\x9b31m \\u202e',
  requestId: 'req\\x1b]0;title\\x07',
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
`,
    )
    const list = await tmn(['dlq', 'list'], { cwd: dir })
    expect(list.code).toBe(0)
    expect(list.out).toContain('notifications:msg-1')
    expect(list.out).not.toMatch(UNSAFE)
    const id = (
      JSON.parse((await tmn(['dlq', 'list', '--json'], { cwd: dir })).out) as {
        data: { letters: { id: string }[] }
      }
    ).data.letters[0]?.id as string
    const shown = await tmn(['dlq', 'show', id], { cwd: dir })
    expect(shown.code).toBe(0)
    expect(shown.out).toContain('from loans')
    expect(shown.out).not.toMatch(UNSAFE)
    const retried = await tmn(['dlq', 'retry', id], { cwd: dir })
    expect(retried.out).not.toMatch(UNSAFE)
    const gone = await tmn(['dlq', 'show', `${id}\x1b[2J`], { cwd: dir })
    expect(gone.err).not.toMatch(UNSAFE)
  }, 240_000)
})
