import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { app } from './src/app'
import { booksService } from './src/modules/books/books.service'

it('the client type comes from the app, and a client over the app instance works', async () => {
  booksService.reset()
  booksService.add({ title: 'Emma', author: 'Jane Austen' })
  const api = treaty(app)
  const { data } = await api.books.get()
  expect(data?.map((book) => book.title)).toEqual(['Emma'])
})
