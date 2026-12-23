import Fastify from 'fastify'
import { bookPage, findBook } from '../database.js'
import {
  answer,
  Book,
  BookPage,
  Id,
  integer,
  Loan,
  Loans,
  Page,
  string,
} from '../fastify-schemas.js'
import { port } from '../schemas.js'

const app = Fastify()
app.get('/hello', { schema: { response: { 200: answer({ message: string }) } } }, async () => ({
  message: 'hello',
}))
app.get<{ Params: { id: number }; Querystring: { loans: number } }>(
  '/members/:id',
  {
    schema: {
      params: Id,
      querystring: Loans,
      response: { 200: answer({ id: integer, loans: integer }) },
    },
  },
  async ({ params, query }) => ({ id: params.id, loans: query.loans }),
)
app.post<{ Body: { title: string; days: number } }>(
  '/loans',
  {
    schema: {
      body: Loan,
      response: { 201: answer({ id: integer, title: string, days: integer }) },
    },
  },
  async ({ body }, reply) => {
    reply.code(201)
    return { id: 1, ...body }
  },
)
app.get<{ Params: { id: number } }>(
  '/books/:id',
  { schema: { params: Id, response: { 200: Book } } },
  async ({ params }, reply) =>
    (await findBook(params.id)) ?? reply.code(404).send({ error: 'missing' }),
)
app.get<{ Querystring: { page: number } }>(
  '/books',
  { schema: { querystring: Page, response: { 200: BookPage } } },
  ({ query }) => bookPage(query.page),
)
await app.listen({ port })
