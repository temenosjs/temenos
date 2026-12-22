import { describe, expect, it } from 'bun:test'
import { type CreateAppOptions, createApp, emit, event, on, t, transaction } from '../src'
import { EVENTS, pruneOutbox, settleEvents, stopEvents } from '../src/events/engine'
import type { Registry } from '../src/plugins/registry'
import { registryOf } from '../src/plugins/registry'
import { fakeDatabase, fakeOutbox } from './fixtures/fake-outbox'

const LoanClosed = event('loan.closed', t.Object({ loanId: t.String() }))
const DAY = 86_400_000

/** An app that has delivered `count` events, the first `old` of them `days` ago. */
async function delivered(
  outbox: CreateAppOptions['outbox'],
  { count = 3, old = 2, days = 8 } = {},
) {
  const { rows, store } = fakeOutbox()
  const app = createApp({ logger: { level: 'silent' }, ...(outbox && { outbox }) })
    .use(fakeDatabase(store).plugin)
    .use(on(LoanClosed, () => {}))
    .get('/close', () =>
      transaction(async () => {
        for (let i = 0; i < count; i++) emit(LoanClosed, { loanId: `l${i}` })
        return 'ok'
      }),
    )
  const registry = registryOf(app as never) as Registry
  await app.handle(new Request('http://localhost/close'))
  await settleEvents(registry)
  const all = [...rows.values()]
  expect(all.map((r) => r.state)).toEqual(Array(count).fill('delivered'))
  for (const row of all.slice(0, old)) row.deliveredAt = new Date(Date.now() - days * DAY)
  return { rows, store, registry }
}

describe('delivered events leave the outbox (ADR-155)', () => {
  it('after 7 days unless the app says otherwise', async () => {
    const { rows, registry } = await delivered(undefined)
    expect(await pruneOutbox(registry)).toBe(2)
    expect(rows.size).toBe(1)
    await stopEvents(registry)
  })

  it('after `keep`, and never with keep: false', async () => {
    const longer = await delivered({ keep: '30d' })
    expect(await pruneOutbox(longer.registry)).toBe(0)
    const shorter = await delivered({ keep: '1d' }, { days: 2 })
    expect(await pruneOutbox(shorter.registry)).toBe(2)
    const never = await delivered({ keep: false }, { days: 4000 })
    expect(await pruneOutbox(never.registry)).toBe(0)
    for (const { registry } of [longer, shorter, never]) await stopEvents(registry)
  })

  it('refuses a keep that is not a duration', () => {
    expect(() => createApp({ outbox: { keep: 'a week' as never } })).toThrow('outbox: { keep }')
  })

  it('goes batch by batch until none is left', async () => {
    const count = EVENTS.pruneBatch * 2 + 1
    const { rows, store, registry } = await delivered(undefined, { count, old: count })
    const limits: number[] = []
    const prune = store.prune as NonNullable<typeof store.prune>
    store.prune = (options) => {
      limits.push(options.limit)
      return prune(options)
    }
    expect(await pruneOutbox(registry)).toBe(count)
    expect(limits).toEqual(Array(3).fill(EVENTS.pruneBatch))
    expect(rows.size).toBe(0)
    await stopEvents(registry)
  })

  it('a store without prune, or one that fails, does no harm', async () => {
    const { store, registry } = await delivered(undefined)
    store.prune = async () => {
      throw new Error('statement timeout')
    }
    expect(await pruneOutbox(registry)).toBe(0)
    delete store.prune
    expect(await pruneOutbox(registry)).toBe(0)
    await stopEvents(registry)
  })
})
