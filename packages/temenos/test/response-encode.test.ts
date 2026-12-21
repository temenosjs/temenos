import { describe, expect, it } from 'bun:test'
import { t } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import { createApp } from '../src/app/create-app'
import {
  fastResponseEncode,
  mirrorFactory,
  withoutPlainUnions,
} from '../src/elysia/response-encode'

// ADR-143: responses with a transform (t.Date above all) are encoded along the paths that hold one,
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

// ADR-144: the copy after encoding skips the member checks of unions whose members are all copied
// as they are (dates, nullable values), with the same result as Elysia's exact-mirror copy.
describe('the copy after encoding', () => {
  const make = mirrorFactory()
  const Nested = t.Object({
    data: t.Array(Row),
    meta: t.Object({ page: t.Integer(), note: t.Optional(t.Nullable(t.String())) }),
    either: t.Optional(
      t.Union([t.Object({ kind: t.Literal('a'), at: t.Date() }), t.Object({ n: t.Number() })]),
    ),
    list: t.Optional(t.Array(t.Union([t.String(), t.Number()]))),
  })

  function same(schema: unknown, value: unknown) {
    if (!make) throw new Error('exact-mirror not found next to elysia')
    const rewritten = withoutPlainUnions(schema)
    const original = make(schema, { TypeCompiler })
    const faster = make(rewritten?.schema ?? schema, { TypeCompiler })
    expect(faster(structuredClone(value))).toStrictEqual(original(structuredClone(value)) as never)
  }

  it('finds Elysia’s exact-mirror and rewrites only plain unions', () => {
    expect(make).toBeFunction()
    expect(withoutPlainUnions(Row)?.changed).toBe(true)
    expect(withoutPlainUnions(t.Object({ id: t.String(), n: t.Number() }))?.changed).toBe(false)
    const ref = t.Object({ at: t.Ref('Thing') })
    expect(withoutPlainUnions(ref)).toBeUndefined()
  })

  it('copies the same as exact-mirror', () => {
    const at = when.toISOString()
    const row = {
      id: 1,
      title: 'Dune',
      createdAt: at,
      deletedAt: null,
      tags: ['sf'],
      extra: { note: 'x', hidden: 1 },
      secret: 'drop me',
    }
    for (const value of [
      row,
      { ...row, deletedAt: at, seenAt: at },
      { ...row, seenAt: undefined },
      { ...row, createdAt: 5, deletedAt: 'not a date' },
      { ...row, deletedAt: undefined },
    ]) {
      same(Row, value)
      same(Nested, { data: [value, value], meta: { page: 1, note: null, extra: true } })
    }
    same(Nested, {
      data: [],
      meta: { page: 1 },
      either: { kind: 'a', at, more: 1 },
      list: [1, 'a'],
    })
    same(Nested, { data: [], meta: { page: 1, note: 'n' }, either: { n: 2, more: 1 } })
    same(Nested, { data: [], meta: { page: 1 }, either: 'neither' })
    same(t.Union([t.String(), t.Null()]), null)
    same(t.Array(t.Nullable(t.Date())), [at, null])
  })

  it('is given to a response check whose cleaner is exact-mirror', () => {
    const check = TypeCompiler.Compile(Row as never) as unknown as {
      Clean: (v: unknown) => unknown
      Encode: (v: unknown) => unknown
    }
    const elysias = make?.(Row, { TypeCompiler }) as (v: unknown) => unknown
    check.Clean = elysias
    const row = {
      id: 1,
      title: 'D',
      createdAt: when,
      deletedAt: null,
      tags: [],
      extra: { note: '' },
    }
    const encoded = check.Encode(row)
    expect(check.Clean).not.toBe(elysias)
    expect(check.Clean({ ...(encoded as object), more: 1 })).toStrictEqual(
      elysias({ ...(encoded as object), more: 1 }) as never,
    )
  })

  it('drops fields the schema does not list from a route', async () => {
    const app = createApp({ logger: { level: 'error' } }).get(
      '/books',
      () => ({
        data: [
          {
            id: 1,
            title: 'Dune',
            createdAt: when,
            deletedAt: null,
            tags: [],
            extra: { note: '', hidden: 1 },
            secret: 's',
          },
        ],
        meta: { page: 1, total: 1, debug: true },
      }),
      { response: Page },
    )
    const body = await (await app.handle(new Request('http://localhost/books'))).json()
    expect(body).toEqual({
      data: [
        {
          id: 1,
          title: 'Dune',
          createdAt: '2026-12-20T10:00:00.000Z',
          deletedAt: null,
          tags: [],
          extra: { note: '' },
        },
      ],
      meta: { page: 1, total: 1 },
    })
  })
})
