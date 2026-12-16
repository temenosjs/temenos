import { afterEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

const { app } = await import('../../app')

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

const librarian = { id: 'librarian-1', role: 'admin' } as const
const asha = { id: 'asha', role: 'member', email: 'asha@example.com' } as const

// #region test
it.skipIf(!reachable)('borrowing a book mails the member, through the queue', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()
  const book = await t
    .as(librarian)
    .books.post({ title: 'Malgudi Days', author: 'R. K. Narayan', isbn: '9780143039655' })

  expect((await t.as(asha).loans.post({ bookId: book.data?.id ?? 0 })).status).toBe(201)

  await t.events.flush() // the listener has run: the mail is queued, not sent yet
  expect(t.queue.scheduled('mail-send')).toHaveLength(1)
  await t.queue.run('mail-send') // what the pg-boss worker does in production
  expect(t.mail.sent[0]).toMatchObject({
    to: 'asha@example.com',
    subject: 'You borrowed "Malgudi Days"',
  })
})
// #endregion test

it.skipIf(!reachable)('the popular list is computed once, then served from the cache', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()
  const book = await t
    .as(librarian)
    .books.post({ title: 'Swami and Friends', author: 'R. K. Narayan', isbn: '9780226568317' })
  await t.as(asha).loans.post({ bookId: book.data?.id ?? 0 })

  const first = await t.client.loans.popular.get()
  expect(first.data).toEqual([{ bookId: book.data?.id ?? 0, title: 'Swami and Friends', loans: 1 }])
  expect(await t.cache.get('books:popular')).toEqual(first.data)
})
