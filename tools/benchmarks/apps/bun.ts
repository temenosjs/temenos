// The same API on plain Bun: `Bun.serve` routes and checks written by hand. Nothing else runs.
import { asc, eq } from 'drizzle-orm'
import { books, db } from './db'

const invalid = () => Response.json({ error: 'invalid' }, { status: 422 })

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  routes: {
    '/hello': { GET: () => Response.json({ message: 'hello' }) },
    '/members/:id': {
      GET: (request) => {
        const id = Number(request.params.id)
        const url = request.url
        const loans = Number(new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('loans'))
        if (!Number.isFinite(id) || !Number.isFinite(loans)) return invalid()
        return Response.json({ id, loans })
      },
    },
    '/loans': {
      POST: async (request) => {
        const body = (await request.json()) as { title?: unknown; days?: unknown }
        const { title, days } = body
        if (typeof title !== 'string' || title === '') return invalid()
        if (!Number.isInteger(days) || (days as number) < 1) return invalid()
        return Response.json({ id: 1, title, days }, { status: 201 })
      },
    },
    '/books/:id': {
      GET: async (request) => {
        const id = Number(request.params.id)
        if (!Number.isFinite(id)) return invalid()
        const [book] = await db.select().from(books).where(eq(books.id, id))
        return book ? Response.json(book) : Response.json({ error: 'missing' }, { status: 404 })
      },
    },
    '/books': {
      GET: async (request) => {
        const url = request.url
        const page = Number(new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('page') ?? 1)
        if (!Number.isFinite(page)) return invalid()
        const data = await db
          .select()
          .from(books)
          .orderBy(asc(books.id))
          .limit(20)
          .offset((page - 1) * 20)
        return Response.json({ data, page })
      },
    },
  },
})
console.error(`listening on ${server.port}`)
