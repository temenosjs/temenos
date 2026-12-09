import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import {
  DateRange,
  Email,
  formatMoney,
  IdParam,
  Money,
  Pagination,
  Phone,
  paginated,
  refine,
  rupees,
  transform,
  Url,
} from '../src/schemas'
import { t } from '../src/schemas/t'
import { ValidationIssuesError } from '../src/validation/issues'

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** Runs a body schema the way a route does and returns status + body. */
async function post(schema: Parameters<typeof t.Object>[0], body: unknown) {
  const app = new Elysia().post('/x', ({ body }) => body, { body: t.Object(schema) })
  const r = await app.handle(new Request('http://localhost/x', json(body)))
  const text = await r.text()
  return {
    status: r.status,
    text,
    json: r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
  }
}

async function get(
  schema: Parameters<typeof t.Object>[0],
  query: string,
  kind: 'query' | 'params' = 'query',
) {
  const app = new Elysia().get(kind === 'query' ? '/x' : '/x/:id', ({ [kind]: v }) => v, {
    [kind]: t.Object(schema),
  } as never)
  const path = kind === 'query' ? `/x${query}` : `/x/${query}`
  const r = await app.handle(new Request(`http://localhost${path}`))
  const text = await r.text()
  return {
    status: r.status,
    text,
    json: r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
  }
}

describe('Email()', () => {
  it('trims and lowercases', async () => {
    const r = await post({ email: Email() }, { email: '  Ann.Reader@Example.COM ' })
    expect(r.json).toEqual({ email: 'ann.reader@example.com' })
  })

  it('rejects an invalid address with a 422 that names the field', async () => {
    const r = await post({ email: Email() }, { email: 'not-an-email' })
    expect(r.status).toBe(422)
    expect(r.text).toContain('/email')
  })

  it('rejects an address longer than 254 characters', async () => {
    const r = await post({ email: Email() }, { email: `${'a'.repeat(250)}@example.com` })
    expect(r.status).toBe(422)
  })

  it('is flagged pii by default and the flag can be turned off', () => {
    expect((Email() as Record<string, unknown>).pii).toBe(true)
    expect((Email({ pii: false }) as Record<string, unknown>).pii).toBe(false)
  })
})

describe('Phone()', () => {
  it("normalizes an Indian number to E.164 with country 'IN'", async () => {
    for (const raw of ['098765 43210', '9876543210', '+91 98765-43210', '  +919876543210 ']) {
      const r = await post({ phone: Phone({ country: 'IN' }) }, { phone: raw })
      expect(r.json).toEqual({ phone: '+919876543210' })
    }
  })

  it('uses the country given: a US number', async () => {
    const r = await post({ phone: Phone({ country: 'US' }) }, { phone: '(650) 253-0000' })
    expect(r.json).toEqual({ phone: '+16502530000' })
  })

  it('without a country accepts only international numbers', async () => {
    const ok = await post({ phone: Phone() }, { phone: '+44 20 7946 0958' })
    expect(ok.json).toEqual({ phone: '+442079460958' })
    const bad = await post({ phone: Phone() }, { phone: '020 7946 0958' })
    expect(bad.status).toBe(422)
  })

  it('rejects numbers that are not valid, with a 422 that names the field', async () => {
    for (const raw of ['12345', 'abc', '']) {
      const r = await post({ phone: Phone({ country: 'IN' }) }, { phone: raw })
      expect(r.status).toBe(422)
      expect(r.text).toContain('/phone')
    }
  })

  it('is flagged pii by default', () => {
    expect((Phone() as Record<string, unknown>).pii).toBe(true)
  })
})

describe('Url()', () => {
  it('trims and accepts http and https', async () => {
    const r = await post({ site: Url() }, { site: '  https://library.example.com/books?x=1 ' })
    expect(r.json).toEqual({ site: 'https://library.example.com/books?x=1' })
    expect((await post({ site: Url() }, { site: 'http://localhost:3000' })).status).toBe(200)
  })

  it('rejects other schemes (javascript:, ftp:, mailto:) and non-urls', async () => {
    for (const raw of [
      'javascript:alert(1)',
      'ftp://x.example.com',
      'mailto:a@b.co',
      'not a url',
      'example.com',
    ]) {
      expect((await post({ site: Url() }, { site: raw })).status).toBe(422)
    }
  })
})

describe('IdParam', () => {
  it('accepts a uuid', async () => {
    const id = '3f2b8c1e-5d4a-4b6e-9c0d-1a2b3c4d5e6f'
    expect((await get(IdParam.properties, id, 'params')).json).toEqual({ id })
  })

  it('rejects anything else', async () => {
    expect((await get(IdParam.properties, '42', 'params')).status).toBe(422)
  })
})

describe('Pagination', () => {
  it('defaults to page 1 with 20 per page', async () => {
    expect((await get(Pagination.properties, '')).json).toEqual({ page: 1, limit: 20 })
  })

  it('reads page and limit from the query string as integers', async () => {
    expect((await get(Pagination.properties, '?page=3&limit=50')).json).toEqual({
      page: 3,
      limit: 50,
    })
  })

  it('refuses a limit above 100, page 0 and fractions', async () => {
    for (const q of ['?limit=101', '?page=0', '?limit=0', '?page=1.5', '?page=abc']) {
      expect((await get(Pagination.properties, q)).status).toBe(422)
    }
  })
})

describe('DateRange', () => {
  it('reads two dates from the query string', async () => {
    const r = await get(DateRange.properties, '?from=2026-01-01&to=2026-01-31')
    expect(r.json).toEqual({ from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T00:00:00.000Z' })
  })

  it('accepts a single day (from equals to)', async () => {
    expect((await get(DateRange.properties, '?from=2026-01-01&to=2026-01-01')).status).toBe(200)
  })

  it('rejects an end before the start and says which field', async () => {
    const seen: unknown[] = []
    const app = new Elysia()
      .onError(({ error }) => {
        seen.push(error)
      })
      .get('/x', ({ query }) => query, { query: DateRange })
    const r = await app.handle(new Request('http://localhost/x?from=2026-02-01&to=2026-01-01'))
    expect(r.status).toBe(422)
    expect(seen[0]).toBeInstanceOf(ValidationIssuesError)
    expect((seen[0] as ValidationIssuesError).issues).toEqual([
      { path: 'to', message: 'to must not be before from' },
    ])
  })
})

describe('Money()', () => {
  it('accepts whole paise', async () => {
    expect((await post({ amount: Money() }, { amount: 125050 })).json).toEqual({ amount: 125050 })
    expect((await post({ amount: Money() }, { amount: 0 })).status).toBe(200)
  })

  it('rejects fractions, strings and negatives by default', async () => {
    for (const amount of [12.5, '1250', -1]) {
      expect((await post({ amount: Money() }, { amount })).status).toBe(422)
    }
  })

  it('takes limits through options', async () => {
    expect((await post({ amount: Money({ minimum: -500 }) }, { amount: -500 })).status).toBe(200)
    expect((await post({ amount: Money({ maximum: 1000 }) }, { amount: 1001 })).status).toBe(422)
  })
})

describe('rupees()', () => {
  it('converts rupees to whole paise', () => {
    expect(rupees(12.5)).toBe(1250)
    expect(rupees(0)).toBe(0)
    expect(rupees(100)).toBe(10000)
  })

  it('is exact where floating point is not', () => {
    expect(rupees(1.005)).toBe(101)
    expect(rupees(0.1 + 0.2)).toBe(30)
    expect(rupees(19.99)).toBe(1999)
  })

  it('handles negative amounts', () => {
    expect(rupees(-2.5)).toBe(-250)
  })

  it('rejects numbers that are not finite', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => rupees(bad)).toThrow(TypeError)
  })
})

describe('formatMoney()', () => {
  it('formats paise as rupees with Indian grouping', () => {
    expect(formatMoney(123450)).toBe('₹1,234.50')
    expect(formatMoney(123456789)).toBe('₹12,34,567.89')
    expect(formatMoney(0)).toBe('₹0.00')
    expect(formatMoney(5)).toBe('₹0.05')
  })

  it('formats negative amounts', () => {
    expect(formatMoney(-250)).toBe('-₹2.50')
  })

  it('takes a locale and a currency', () => {
    expect(formatMoney(123450, { locale: 'en-US', currency: 'USD' })).toBe('$1,234.50')
  })

  it('uses the currency’s own number of decimals', () => {
    expect(formatMoney(1234, { locale: 'ja-JP', currency: 'JPY' })).toMatch(/1,234/)
  })

  it('rejects an amount that is not whole minor units', () => {
    expect(() => formatMoney(12.5)).toThrow(TypeError)
  })
})

describe('paginated()', () => {
  const Book = t.Object({ id: t.Number(), title: t.String() })
  const Page = paginated(Book)

  it('describes { data, meta } and strips unknown fields', async () => {
    const app = new Elysia().get(
      '/books',
      () => ({
        data: [{ id: 1, title: 'Dune', secret: 'x' }],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      }),
      { response: Page },
    )
    const r = await app.handle(new Request('http://localhost/books'))
    expect(await r.json()).toEqual({
      data: [{ id: 1, title: 'Dune' }],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
    })
  })
})

describe('transform()', () => {
  it('maps a validated value with a custom function', async () => {
    const r = await post(
      { isbn: transform(t.String(), (v) => v.replaceAll('-', '')) },
      { isbn: '978-0-441-17271-9' },
    )
    expect(r.json).toEqual({ isbn: '9780441172719' })
  })

  it('can change the type', async () => {
    const r = await post({ n: transform(t.String(), (v) => v.length) }, { n: 'abcd' })
    expect(r.json).toEqual({ n: 4 })
  })
})

describe('refine()', () => {
  const Loan = t.Object({ borrowedAt: t.Date(), dueAt: t.Date(), days: t.Integer() })
  const Checked = refine(Loan, [
    {
      path: 'dueAt',
      message: 'dueAt must be after borrowedAt',
      check: (v) => v.dueAt > v.borrowedAt,
    },
    { path: 'days', message: 'days must be at most 30', check: (v) => v.days <= 30 },
  ])

  const run = async (body: unknown) => {
    const seen: unknown[] = []
    const app = new Elysia()
      .onError(({ error }) => {
        seen.push(error)
      })
      .post('/x', ({ body }) => body, { body: Checked })
    const r = await app.handle(new Request('http://localhost/x', json(body)))
    return { status: r.status, seen }
  }

  it('passes a value that satisfies every rule, with inner transforms already applied', async () => {
    const r = await run({ borrowedAt: '2026-01-01', dueAt: '2026-01-15', days: 14 })
    expect(r.status).toBe(200)
  })

  it('reports every failed rule with its field path', async () => {
    const r = await run({ borrowedAt: '2026-01-10', dueAt: '2026-01-01', days: 45 })
    expect(r.status).toBe(422)
    expect((r.seen[0] as ValidationIssuesError).issues).toEqual([
      { path: 'dueAt', message: 'dueAt must be after borrowedAt' },
      { path: 'days', message: 'days must be at most 30' },
    ])
  })

  it('still fails the plain schema first when a field is the wrong type', async () => {
    const r = await run({ borrowedAt: '2026-01-01', dueAt: '2026-01-15', days: 'x' })
    expect(r.status).toBe(422)
    expect(r.seen[0]).not.toBeInstanceOf(ValidationIssuesError)
  })
})
