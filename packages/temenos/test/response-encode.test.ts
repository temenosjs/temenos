import { describe, expect, it } from 'bun:test'
import { t } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import { createApp } from '../src/app/create-app'
import { fastResponseEncode } from '../src/elysia/response-encode'

// ADR-142: responses with a transform (t.Date above all) are encoded along the paths that hold one,
// with the same result as TypeBox's own walk, which still runs for anything else.

fastResponseEncode()
const Kind = Symbol.for('TypeBox.Kind')

/** TypeBox's own Encode, as it was before the patch. */
async function typeboxEncode(schema: unknown, value: unknown): Promise<unknown> {
  const { TransformEncode } = await import('@sinclair/typebox/value')
  const compiled = TypeCompiler.Compile(schema as never)
  const encoded = TransformEncode(schema as never, [], value)
  if (!compiled.Check(encoded)) throw new Error('does not match')
  return encoded
}

async function both(schema: unknown, value: unknown) {
  let expected: unknown
  let expectedError: unknown
  try {
    expected = await typeboxEncode(schema, value)
  } catch (error) {
    expectedError = error
  }
  const compiled = TypeCompiler.Compile(schema as never)
  if (expectedError) {
    expect(() => compiled.Encode(value)).toThrow()
    return
  }
  expect(compiled.Encode(value as never)).toEqual(expected as never)
}

const when = new Date('2026-12-20T10:00:00.000Z')
const Row = t.Object({
  id: t.Integer(),
  title: t.String(),
  createdAt: t.Date(),
  deletedAt: t.Nullable(t.Date()),
  seenAt: t.Optional(t.Date()),
  tags: t.Array(t.String()),
  extra: t.Object({ note: t.String() }),
})
const Page = t.Object({
  data: t.Array(Row),
  meta: t.Object({ page: t.Integer(), total: t.Integer() }),
})

describe('response encoding', () => {
  it('gives what TypeBox gives for rows with dates, nullable and optional dates', async () => {
    const row = {
      id: 1,
      title: 'Dune',
      createdAt: when,
      deletedAt: null,
      tags: ['sf'],
      extra: { note: 'x' },
    }
    await both(Row, row)
    await both(Row, { ...row, deletedAt: when, seenAt: when })
    await both(Row, { ...row, seenAt: undefined })
    await both(Row, { ...row, createdAt: '2026-12-20T10:00:00Z' })
    await both(Row, { ...row, createdAt: '2026-12-20' })
    await both(Row, { ...row, createdAt: when.getTime() })
    await both(Page, {
      data: [row, { ...row, id: 2, deletedAt: when }],
      meta: { page: 1, total: 2 },
    })
    await both(Page, { data: [], meta: { page: 1, total: 0 } })
  })

  it('fails where TypeBox fails', async () => {
    const row = {
      id: 1,
      title: 'Dune',
      createdAt: when,
      deletedAt: null,
      tags: [],
      extra: { note: '' },
    }
    await both(Row, { ...row, createdAt: new Date(Number.NaN) })
    await both(Row, { ...row, createdAt: 'not a date' })
    await both(Row, { ...row, title: 5 })
    await both(Page, { data: [{ ...row, id: 'x' }], meta: { page: 1, total: 1 } })
  })

  it('handles unions of objects, dates in arrays and top-level dates', async () => {
    const Either = t.Union([
      t.Object({ kind: t.Literal('a'), at: t.Date() }),
      t.Object({ kind: t.Literal('b'), n: t.Number() }),
    ])
    await both(Either, { kind: 'a', at: when })
    await both(Either, { kind: 'b', n: 2 })
    await both(t.Array(t.Date()), [when, when])
    await both(t.Date(), when)
    await both(t.Object({ at: t.Union([t.Date(), t.Literal('never')]) }), { at: 'never' })
  })

  it('does not change the object the handler returned', () => {
    const row = {
      id: 1,
      title: 'Dune',
      createdAt: when,
      deletedAt: null,
      tags: [],
      extra: { note: '' },
    }
    const encoded = TypeCompiler.Compile(Row as never).Encode(row) as Record<string, unknown>
    expect(encoded.createdAt).toBe(when.toISOString())
    expect(row.createdAt).toBe(when)
  })

  it('leaves schemas it does not cover to TypeBox', async () => {
    const Recursive = t.Recursive((self) => t.Object({ at: t.Date(), children: t.Array(self) }))
    await both(Recursive, { at: when, children: [{ at: when, children: [] }] })
    const Transformed = t
      .Transform(t.Object({ n: t.Number() }))
      .Decode((v) => v)
      .Encode((v) => ({ n: (v as { n: number }).n + 1 }))
    await both(Transformed, { n: 1 })
    expect((Recursive as unknown as Record<symbol, unknown>)[Kind]).toBeDefined()
  })

  it('sends the same JSON from a route', async () => {
    const app = createApp({ logger: { level: 'error' } }).get(
      '/books',
      () => ({
        data: [
          { id: 1, title: 'Dune', createdAt: when, deletedAt: null, tags: [], extra: { note: '' } },
        ],
        meta: { page: 1, total: 1 },
      }),
      { response: Page },
    )
    const response = await app.handle(new Request('http://localhost/books'))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Record<string, unknown>[] }
    expect(body.data[0]?.createdAt).toBe('2026-12-20T10:00:00.000Z')
    expect(body.data[0]?.deletedAt).toBeNull()
  })
})

describe('the date-time format', () => {
  it('answers what toISOString writes the same as Elysia does', async () => {
    const { FormatRegistry } = await import('elysia/type-system')
    const { isPlainIsoDate } = await import('../src/elysia/response-encode')
    const format = FormatRegistry.Get('date-time') as (v: string) => boolean
    for (let i = 0; i < 2000; i++) {
      const date = new Date(
        Date.UTC(1970 + (i % 120), i % 12, 1 + (i % 31), i % 24, i % 60, (i * 7) % 60, i % 1000),
      )
      expect(format(date.toISOString())).toBe(true)
    }
    for (const bad of [
      '2026-13-01T00:00:00.000Z',
      '2026-00-10T00:00:00.000Z',
      '2026-01-01T25:00:00.000Z',
      '2026-01-01T23:60:00.000Z',
      '2026-01-01T23:59:60.000Z',
      '2026-01-01 23:59:59.000Z',
      '2026-01-0xT00:00:00.000Z',
    ])
      expect(isPlainIsoDate(bad)).toBe(false)
    expect(isPlainIsoDate('2026-02-29T00:00:00.000Z')).toBe(false) // left to Elysia's check
    expect(format('not a date')).toBe(false)
    expect(format('2026-12-20T10:00:00Z')).toBe(true)
  })
})
