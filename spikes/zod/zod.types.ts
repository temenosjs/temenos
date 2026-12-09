import { treaty } from '@elysiajs/eden'
import type { App } from './zod'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const api = treaty<App>('localhost')
async function check() {
  // KNOWN LIMITATION: Eden types Standard Schema bodies from the *output* type, so a field with a
  // Zod default (days) is required in the client even though the server fills it in.
  // @ts-expect-error days is required by Eden's types
  await api.loans.post({ bookId: 'bk_1', memberPhone: '9' })
  const r = await api.loans.post({ bookId: 'bk_1', days: 14, memberPhone: '9' })
  ok<Eq<IsAny<typeof r.data>, false>>()
  ok<
    Eq<
      typeof r.data,
      { id: number; bookId: string; dueAt: Date; status: 'active' | 'returned' } | null
    >
  >()
  // @ts-expect-error bookId must be a string
  await api.loans.post({ bookId: 1, days: 14, memberPhone: '9' })
  const list = await api.loans.get({ query: { page: 2 } })
  ok<Eq<IsAny<typeof list.data>, false>>()
  const mixed = await api.mixed.post({ n: 1 })
  ok<Eq<typeof mixed.data, { n: number } | null>>()
}
void check
