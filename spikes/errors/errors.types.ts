import { treaty } from '@elysiajs/eden'
import type { App } from './errors'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const api = treaty<App>('localhost')
async function check() {
  const r = await api.loans.post()
  if (r.error) {
    ok<Eq<IsAny<typeof r.error.value>, false>>()
    if (r.error.status === 409) {
      ok<Eq<typeof r.error.value.code, 'ALREADY_BORROWED' | 'OVERDUE_LOANS'>>()
    }
    if (r.error.status === 404) {
      ok<Eq<typeof r.error.value.code, 'BOOK_NOT_FOUND'>>()
    }
  }
  ok<Eq<typeof r.data, { id: number } | null>>()
}
void check
