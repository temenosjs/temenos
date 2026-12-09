import { treaty } from '@elysiajs/eden'
import type { App } from './macro'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}
const api = treaty<App>('localhost')
async function check() {
  const r = await api.b.post({ bookId: 's' })
  ok<Eq<typeof r.data, { id: number } | null>>()
  if (r.error) {
    if (r.error.status === 409)
      ok<Eq<typeof r.error.value.code, 'ALREADY_BORROWED' | 'OVERDUE_LOANS'>>()
    if (r.error.status === 404) ok<Eq<typeof r.error.value.code, 'BOOK_NOT_FOUND'>>()
    // @ts-expect-error code not in the union
    if (r.error.status === 409) ok<Eq<typeof r.error.value.code, 'OTHER'>>()
  }
}
void check
