import express from 'express'
import { bookPage, findBook } from '../database.js'
import { Id, Loan, Loans, Page, port } from '../schemas.js'

const app = express()
// a hash of every answer, which the other frameworks do not make
app.set('etag', false)
app.use(express.json())
app.get('/hello', (_req, res) => {
  res.json({ message: 'hello' })
})
app.get('/members/:id', (req, res) => {
  res.json({ ...Id.parse(req.params), ...Loans.parse(req.query) })
})
app.post('/loans', (req, res) => {
  res.status(201).json({ id: 1, ...Loan.parse(req.body) })
})
app.get('/books/:id', async (req, res) => {
  const book = await findBook(Id.parse(req.params).id)
  if (book) res.json(book)
  else res.status(404).json({ error: 'missing' })
})
app.get('/books', async (req, res) => {
  res.json(await bookPage(Page.parse(req.query).page))
})
app.listen(port)
