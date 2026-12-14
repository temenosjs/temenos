// Runtime proof: three services on their own ports, a prefix-stripping proxy in front, and one
// Eden client typed as the whole system. Run: bun src/run.ts
import { treaty } from '@elysiajs/eden'
import type { LibrarySystem } from './system'

process.env.CATALOG_URL = 'localhost:3101'
process.env.MEMBERS_URL = 'localhost:3102'
const { app: catalog } = await import('@spike-ms/catalog')
const { app: members } = await import('@spike-ms/members')
const { app: loans } = await import('@spike-ms/loans')
catalog.listen(3101)
members.listen(3102)
loans.listen(3103)

const upstream: Record<string, string> = {
  catalog: 'http://localhost:3101',
  members: 'http://localhost:3102',
  loans: 'http://localhost:3103',
}
const gateway = Bun.serve({
  port: 3100,
  fetch(req) {
    const url = new URL(req.url)
    const [, service, ...rest] = url.pathname.split('/')
    const base = service ? upstream[service] : undefined
    if (!base) return Response.json({ code: 'NOT_FOUND' }, { status: 404 })
    return fetch(`${base}/${rest.join('/')}${url.search}`, {
      method: req.method,
      headers: req.headers,
      body: req.body,
    })
  },
})

const api = treaty<LibrarySystem>('localhost:3100')
const books = await api.catalog.books.get()
console.log(
  'GET /catalog/books ->',
  books.status,
  books.data?.map((b) => b.title),
)
const ok = await api.loans.loans.post({ memberId: 'm-1', bookId: 'b-1' })
console.log('POST /loans/loans (b-1) ->', ok.status, ok.data)
const busy = await api.loans.loans.post({ memberId: 'm-1', bookId: 'b-2' })
console.log('POST /loans/loans (b-2) ->', busy.status, busy.error?.value)
const missing = await api.loans.loans.post({ memberId: 'm-1', bookId: 'b-404' })
console.log('POST /loans/loans (b-404) ->', missing.status, missing.error?.value)
const suspended = await api.members.members({ id: 'm-9' }).standing.get()
console.log('GET /members/members/m-9/standing ->', suspended.status, suspended.error?.value)

gateway.stop(true)
await Promise.all([catalog.stop(), members.stop(), loans.stop()])
process.exit(0)
