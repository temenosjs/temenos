import { expect, it } from 'bun:test'
import {
  type DateRange,
  Email,
  Money,
  type Pagination,
  Phone,
  paginated,
  refine,
  transform,
  Url,
} from '../../src/schemas'
import { t } from '../../src/schemas/t'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

it('schemas have exact static types, with no any', () => {
  const Member = t.Object({
    email: Email(),
    phone: Phone({ country: 'IN' }),
    site: Url(),
    fee: Money(),
  })
  type Member = typeof Member.static
  ok<Eq<IsAny<Member>, false>>()
  ok<Eq<Member, { email: string; phone: string; site: string; fee: number }>>()
  ok<Eq<typeof Pagination.static, { page: number; limit: number }>>()
  ok<Eq<typeof DateRange.static, { from: Date; to: Date }>>()

  const Page = paginated(t.Object({ id: t.Number() }))
  ok<
    Eq<
      typeof Page.static,
      {
        data: { id: number }[]
        meta: { page: number; limit: number; total: number; totalPages: number }
      }
    >
  >()

  const length = transform(t.String(), (v) => v.length)
  ok<Eq<typeof length.static, number>>()

  const Checked = refine(t.Object({ a: t.Number(), b: t.Number() }), [
    { path: 'b', message: 'b must be at least a', check: (v) => v.b >= v.a },
  ])
  ok<Eq<typeof Checked.static, { a: number; b: number }>>()
  expect(Member).toBeDefined()
})

it('rejects an unknown country code at compile time', () => {
  // @ts-expect-error not an ISO country code
  const bad = () => Phone({ country: 'XX' })
  void bad
})

it('refine rules are checked against the schema type', () => {
  refine(t.Object({ a: t.Number() }), [
    // @ts-expect-error `nope` does not exist on the value
    { path: 'a', message: 'm', check: (v) => v.nope > 1 },
  ])
})
