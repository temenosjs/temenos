import { bodyParser } from '@koa/bodyparser'
import Router from '@koa/router'
import Koa from 'koa'
import { bookPage, findBook } from '../database.js'
import { Id, Loan, Loans, Page, port } from '../schemas.js'

const router = new Router()
router.get('/hello', (ctx) => {
  ctx.body = { message: 'hello' }
})
router.get('/members/:id', (ctx) => {
  ctx.body = { ...Id.parse(ctx.params), ...Loans.parse(ctx.query) }
})
router.post('/loans', (ctx) => {
  ctx.status = 201
  ctx.body = { id: 1, ...Loan.parse(ctx.request.body) }
})
router.get('/books/:id', async (ctx) => {
  const book = await findBook(Id.parse(ctx.params).id)
  if (!book) ctx.throw(404)
  ctx.body = book
})
router.get('/books', async (ctx) => {
  ctx.body = await bookPage(Page.parse(ctx.query).page)
})
new Koa().use(bodyParser()).use(router.routes()).listen(port)
