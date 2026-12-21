import { describe, expect, it } from 'bun:test'
import { t } from 'temenos'
import { sampleOf } from '../src/samples'

describe('sampleOf()', () => {
  it('takes examples, then defaults, then a placeholder of the right type', () => {
    const schema = t.Object({
      title: t.String({ examples: ['Dune', 'Emma'] }),
      fine: t.Number({ default: 40 }),
      memberName: t.String(),
      email: t.String({ format: 'email' }),
      copies: t.Integer({ minimum: 2 }),
      overdue: t.Boolean(),
      status: t.Union([t.Literal('active'), t.Literal('closed')]),
      note: t.Optional(t.String()),
      tags: t.Array(t.String()),
      branch: t.Object({ city: t.String() }),
      returnedOn: t.Union([t.Null(), t.String({ format: 'date' })]),
    })
    const sample = sampleOf(JSON.parse(JSON.stringify(schema))) as Record<string, unknown>
    expect(sample).toMatchObject({
      title: 'Dune',
      fine: 40,
      memberName: 'Sample member name',
      email: 'member@example.com',
      copies: 2,
      overdue: true,
      status: 'active',
      note: 'Sample note',
      tags: ['Sample tag'],
      branch: { city: 'Sample city' },
    })
    expect(sample.returnedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('pads to minLength', () => {
    expect((sampleOf({ type: 'string', minLength: 20 }, 'code') as string).length).toBe(20)
  })
})
