// MICROSERVICES §6.2 / §9, M4: read models kept from another service's events, rebuilt by replay.
import { afterEach, describe, expect, it } from 'bun:test'
import {
  Broker,
  createApp,
  currentTenant,
  emit,
  event,
  readModel,
  t,
  tenantFromHeader,
} from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { registryOf } from '../src/plugins/registry'
import { replayReadModel } from '../src/read-models'
import { memoryBroker, testApp } from '../src/testing'

const BookUpdated = event(
  'catalog.book-updated',
  t.Object({ bookId: t.String(), title: t.String() }),
  { version: 1 },
)
const BookRemoved = event('catalog.book-removed', t.Object({ bookId: t.String() }), { version: 1 })

const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

function system() {
  const broker = memoryBroker()
  const titles = new Map<string, string>()
  const bookTitles = readModel('book-titles', { reset: () => titles.clear() })
    .from(BookUpdated, ({ bookId, title }) => {
      titles.set(bookId, title)
    })
    .from(BookRemoved, ({ bookId }) => {
      titles.delete(bookId)
    })
  const catalogApp = createApp({ service: { name: 'catalog' }, logger: { level: 'silent' } })
    .post('/books/:id/:title', ({ params }) => {
      emit(BookUpdated, { bookId: params.id, title: params.title })
      return 'ok'
    })
    .delete('/books/:id', ({ params }) => {
      emit(BookRemoved, { bookId: params.id })
      return 'ok'
    })
  const loansApp = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(
    bookTitles,
  )
  const catalog = testApp(catalogApp, { overrides: [[Broker, broker]] })
  const loans = testApp(loansApp, { overrides: [[Broker, broker]] })
  stops.push(
    () => catalog.stop(),
    () => loans.stop(),
  )
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await catalog.events.flush()
      await broker.settle()
      await loans.events.flush()
    }
  }
  return { broker, titles, catalog, loans, loansApp, settle }
}

describe('readModel()', () => {
  it("keeps a copy of another service's data from its events", async () => {
    const s = system()
    await s.loans.ready()
    await s.catalog.request('/books/b-1/Dune', { method: 'POST' })
    await s.catalog.request('/books/b-2/Emma', { method: 'POST' })
    await s.catalog.request('/books/b-1', { method: 'DELETE' })
    await s.settle()
    expect([...s.titles]).toEqual([['b-2', 'Emma']])
  })

  it('is rebuilt by replay: reset, then every kept message in the order it happened', async () => {
    const s = system()
    await s.loans.ready()
    await s.catalog.request('/books/b-1/Dune', { method: 'POST' })
    await s.catalog.request('/books/b-2/Emma', { method: 'POST' })
    await s.catalog.request('/books/b-1', { method: 'DELETE' })
    await s.catalog.request('/books/b-2/Emma%202', { method: 'POST' })
    await s.settle()
    // the copy went wrong (a bug in a handler, a lost table)
    s.titles.clear()
    s.titles.set('stale', 'x')
    const registry = registryOf(s.loansApp)
    if (!registry) throw new Error('no registry')
    const result = await replayReadModel(registry, 'book-titles')
    expect(result).toEqual({
      readModel: 'book-titles',
      reset: true,
      applied: 4,
      skipped: 0,
      topics: ['catalog.book-updated.v1', 'catalog.book-removed.v1'],
    })
    expect([...s.titles]).toEqual([['b-2', 'Emma 2']])
  })

  it('a replayed message runs in the tenant it was emitted in (ADR-197)', async () => {
    const broker = memoryBroker()
    const seen: Array<[string, string | null]> = []
    const model = readModel('book-tenants').from(BookUpdated, ({ bookId }) => {
      seen.push([bookId, currentTenant()])
    })
    const tenant = tenantFromHeader('x-tenant')
    const quiet = { level: 'silent' } as const
    const catalogApp = createApp({ service: { name: 'catalog' }, logger: quiet, tenant }).post(
      '/books/:id',
      ({ params }) => {
        emit(BookUpdated, { bookId: params.id, title: 'Dune' })
        return 'ok'
      },
    )
    const loansApp = createApp({ service: { name: 'loans' }, logger: quiet, tenant }).use(model)
    const catalog = testApp(catalogApp, { overrides: [[Broker, broker]] })
    const loans = testApp(loansApp, { overrides: [[Broker, broker]] })
    stops.push(
      () => catalog.stop(),
      () => loans.stop(),
    )
    await loans.ready()
    await catalog.request('/books/b-1', { method: 'POST', headers: { 'x-tenant': 'acme' } })
    await catalog.request('/books/b-2', { method: 'POST', headers: { 'x-tenant': 'zed' } })
    for (let i = 0; i < 3; i++) {
      await catalog.events.flush()
      await broker.settle()
      await loans.events.flush()
    }
    const live = [...seen]
    expect(live).toEqual([
      ['b-1', 'acme'],
      ['b-2', 'zed'],
    ])
    seen.length = 0
    const registry = registryOf(loansApp)
    if (!registry) throw new Error('no registry')
    await replayReadModel(registry, 'book-tenants')
    expect(seen).toEqual(live)
  })

  it('replays only recent messages over the copy with since and keep', async () => {
    const s = system()
    await s.loans.ready()
    await s.catalog.request('/books/b-1/Dune', { method: 'POST' })
    await s.settle()
    await Bun.sleep(20)
    const since = new Date()
    await s.catalog.request('/books/b-2/Emma', { method: 'POST' })
    await s.settle()
    s.titles.delete('b-2')
    const registry = registryOf(s.loansApp)
    if (!registry) throw new Error('no registry')
    const result = await replayReadModel(registry, 'book-titles', { since, keep: true })
    expect(result.applied).toBe(1)
    expect(result.reset).toBe(false)
    expect([...s.titles].sort()).toEqual([
      ['b-1', 'Dune'],
      ['b-2', 'Emma'],
    ])
  })

  it('refuses events of its own service, a second handler, and an unknown name', async () => {
    const Local = event('book.shelved', t.Object({ bookId: t.String() }))
    expect(() => readModel('shelves').from(Local, () => undefined)).toThrow(/need a version/)
    expect(() =>
      readModel('titles')
        .from(BookUpdated, () => undefined)
        .from(BookUpdated, () => undefined),
    ).toThrow(/already handles/)
    expect(() => readModel('Book Titles')).toThrow(TemenosConfigError)
    const s = system()
    await s.loans.ready()
    const registry = registryOf(s.loansApp)
    if (!registry) throw new Error('no registry')
    await expect(replayReadModel(registry, 'nope')).rejects.toThrow(/It has: book-titles/)
  })

  it('needs a broker to replay', async () => {
    const titles = readModel('titles').from(BookUpdated, () => undefined)
    const app = createApp({ service: { name: 'loans' }, logger: { level: 'silent' } }).use(titles)
    const test = testApp(app)
    stops.push(() => test.stop())
    await test.ready()
    const registry = registryOf(app)
    if (!registry) throw new Error('no registry')
    await expect(replayReadModel(registry, 'titles')).rejects.toThrow(/no broker plugin/)
  })
})
