// Fastify checks requests and writes answers with JSON Schema, both compiled at start.
const integer = { type: 'integer' } as const
const string = { type: 'string' } as const
export const Book = {
  type: 'object',
  properties: { id: integer, title: string, author: string, year: integer },
} as const
export const Id = {
  type: 'object',
  required: ['id'],
  properties: { id: integer },
} as const
export const Loans = {
  type: 'object',
  required: ['loans'],
  properties: { loans: integer },
} as const
export const Page = {
  type: 'object',
  properties: { page: { type: 'integer', default: 1 } },
} as const
export const Loan = {
  type: 'object',
  required: ['title', 'days'],
  properties: { title: { type: 'string', minLength: 1 }, days: { type: 'integer', minimum: 1 } },
} as const
export const BookPage = {
  type: 'object',
  properties: { data: { type: 'array', items: Book }, page: integer },
} as const
export const answer = (properties: Record<string, object>) =>
  ({ type: 'object', properties }) as const
export { integer, string }
