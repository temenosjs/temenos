import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { app } from './app'
import { bookService } from './books.service'

it('the client type comes from the app, and a client over the app instance works', async () => {
  bookService.reset()
  bookService.add({ title: 'Emma', author: 'Jane Austen' })
  const api = treaty(app)
  const { data } = await api.books.get()
  expect(data?.map((book) => book.title)).toEqual(['Emma'])
})
