// The production API on plain Bun: `Bun.serve` with the features of by-hand.ts.
import { cached, HttpError, handle, metricsText } from './by-hand'
import { book, bookPage, borrow } from './queries'

const number = (value: string | null | undefined) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new HttpError(422, 'Invalid number')
  return parsed
}

Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  maxRequestBodySize: 1024 * 1024,
  routes: {
    '/hello': { GET: () => Response.json({ message: 'hello' }) },
    '/metrics': { GET: () => new Response(metricsText()) },
    '/me': {
      GET: (request, server) =>
        handle(request, '/me', server.requestIP(request)?.address ?? '', ({ id }) => ({ id })),
    },
    '/books/:id': {
      GET: (request, server) =>
        handle(request, '/books/:id', server.requestIP(request)?.address ?? '', () =>
          book(number(request.params.id)),
        ),
    },
    '/books/:id/cached': {
      GET: (request, server) =>
        handle(request, '/books/:id/cached', server.requestIP(request)?.address ?? '', () => {
          const id = number(request.params.id)
          return cached(`by-hand:book:${id}`, () => book(id))
        }),
    },
    '/books': {
      GET: (request, server) =>
        handle(request, '/books', server.requestIP(request)?.address ?? '', () => {
          const url = request.url
          const query = new URLSearchParams(url.slice(url.indexOf('?') + 1))
          return bookPage(number(query.get('page') ?? '1'))
        }),
    },
    '/loans': {
      POST: (request, server) =>
        handle(
          request,
          '/loans',
          server.requestIP(request)?.address ?? '',
          async (member) => {
            const { title, days } = (await request.json()) as { title?: unknown; days?: unknown }
            if (typeof title !== 'string' || title === '')
              throw new HttpError(422, 'title is required')
            if (typeof days !== 'number' || !Number.isInteger(days) || days < 1)
              throw new HttpError(422, 'days must be a whole number')
            return borrow(member.id, { title, days })
          },
          201,
        ),
    },
  },
})
