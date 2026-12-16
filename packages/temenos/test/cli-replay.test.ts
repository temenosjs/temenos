import { afterAll, describe, expect, it } from 'bun:test'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

/** An app with a read model, and a broker that keeps three messages of its events. */
const APP = `import { Broker, createApp, definePlugin, event, readModel, t } from 'temenos'
import { memoryBroker } from 'temenos/testing'

const BookUpdated = event('catalog.book-updated', t.Object({ bookId: t.String(), title: t.String() }), { version: 1 })
const broker = memoryBroker()
const at = (n) => new Date(Date.now() - (10 - n) * 60_000).toISOString()
for (const [n, bookId, title] of [[1, 'b-1', 'Dune'], [2, 'b-2', 'Emma'], [9, 'b-1', 'Dune, revised']])
  await broker.publish({ id: 'm' + n, topic: 'catalog.book-updated.v1', type: 'catalog.book-updated', version: 1,
    occurredAt: at(n), source: 'catalog', requestId: null, actor: null, headers: {}, payload: { bookId, title } })

const titles = new Map()
const bookTitles = readModel('book-titles', { reset: () => titles.clear() })
  .from(BookUpdated, ({ bookId, title }) => void titles.set(bookId, title))

const fakeBroker = definePlugin({ name: 'fake-broker', provides: Broker, setup: ({ provide }) => provide(Broker, broker) })
export const app = createApp({ service: { name: 'loans' } }).use(fakeBroker()).use(bookTitles)
`

describe('tmn replay', () => {
  it('lists read models and rebuilds one from the broker', async () => {
    const dir = await scaffold('replay', [
      '--database',
      'none',
      '--auth',
      'none',
      '--queue',
      'none',
    ])
    await writeFile(join(dir, 'src/app.ts'), APP)
    const run = async (...args: string[]) =>
      JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json

    expect((await run('replay')).data.readModels).toEqual([
      { name: 'book-titles', resets: true, topics: ['catalog.book-updated.v1'] },
    ])
    expect((await run('replay', 'book-titles')).error.code).toBe('CONFIRM')
    expect((await run('replay', 'book-titles', '--yes')).data).toMatchObject({
      reset: true,
      applied: 3,
    })
    expect((await run('replay', 'book-titles', '--since', '5m', '--keep')).data).toMatchObject({
      reset: false,
      applied: 1,
    })
    expect((await run('replay', 'nope', '--yes')).error.code).toBe('REPLAY_REFUSED')
    expect((await run('replay', 'book-titles', '--since', 'yesterday', '--keep')).error.code).toBe(
      'USAGE',
    )
    const plain = await tmn(['replay', 'book-titles', '--yes'], { cwd: dir })
    expect(plain.out).toContain('book-titles: 3 messages applied after a reset')
  })
})
