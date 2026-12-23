import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { bookPage, findBook } from '../database.js'
import { Id, Loan, Loans, Page } from '../schemas.js'
import { serve } from '../serve-hono.js'

const app = new Hono()
  .get('/hello', (c) => c.json({ message: 'hello' }))
  .get('/members/:id', zValidator('param', Id), zValidator('query', Loans), (c) =>
    c.json({ ...c.req.valid('param'), ...c.req.valid('query') }),
  )
  .post('/loans', zValidator('json', Loan), (c) => c.json({ id: 1, ...c.req.valid('json') }, 201))
  .get('/books/:id', zValidator('param', Id), async (c) => {
    const book = await findBook(c.req.valid('param').id)
    return book ? c.json(book) : c.json({ error: 'missing' }, 404)
  })
  .get('/books', zValidator('query', Page), async (c) =>
    c.json(await bookPage(c.req.valid('query').page)),
  )
await serve(app.fetch)
