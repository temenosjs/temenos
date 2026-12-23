import { expect, it } from 'bun:test'
import { createApp, emit, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import {
  BookRemoved,
  BookSaved,
  bookIndexing,
  bookRemoval,
  searchRoutes,
} from './modules/books/books.search'
import { load } from './test-env'

const { app: meilisearchApp } = await load(() => import('./meilisearch'))
const { app: typesenseApp } = await load(() => import('./typesense'))

// #region test
// without the plugin the index is kept in memory, so the test needs no search server
const books = createApp().use(bookIndexing).use(searchRoutes)

it('finds a book that was saved', async () => {
  const t = testApp(books)
  const dune = { id: 'b1', title: 'Dune', author: 'Frank Herbert', genre: 'scifi', year: 1965 }
  await runWithContext(books, () => emit(BookSaved, dune))
  await t.events.flush() // the listener has updated the index

  const found = await t.client.search.get({ query: { q: 'dune' } })
  expect(found.data?.hits[0]?.id).toBe('b1')
  await t.stop()
})
// #endregion test

it('the search pages behave as written', async () => {
  const each = createApp().use(bookIndexing).use(bookRemoval).use(searchRoutes)
  const t = testApp(each)
  const book = { id: 'b2', title: 'Emma', author: 'Jane Austen', genre: 'classic', year: 1815 }
  await runWithContext(each, () => emit(BookSaved, book))
  await t.events.flush()
  const all = await t.client.search.get({ query: { q: '', genre: 'classic' } })
  expect(all.data).toEqual({
    hits: [book],
    total: 1,
    page: 1,
    limit: 20,
    facets: { genre: { classic: 1 } },
  })
  await runWithContext(each, () => emit(BookRemoved, { id: 'b2' }))
  await t.events.flush()
  expect((await t.client.search.get({ query: { q: '' } })).data?.total).toBe(0)
  await t.stop()
  for (const app of [meilisearchApp, typesenseApp]) expect(app.routes.length).toBeGreaterThan(0)
})
