import { treaty } from '@elysiajs/eden'
import type { LibraryMerged, LibrarySystem } from './system'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

export async function prefixed() {
  const api = treaty<LibrarySystem>('localhost:3000')
  const books = await api.catalog.books.get()
  ok<Eq<typeof books.data, { id: string; title: string; available: boolean }[] | null>>()
  const s = await api.members.members({ id: 'm-1' }).standing.get()
  ok<Eq<typeof s.data, { memberId: string; canBorrow: boolean; finesDue: number } | null>>()
  const loan = await api.loans.loans.post({ memberId: 'm-1', bookId: 'b-1' })
  ok<Eq<typeof loan.data, { loanId: string; title: string } | null>>()
  if (loan.error && loan.error.status === 409) {
    ok<Eq<IsAny<typeof loan.error.value.code>, false>>()
    const c: typeof loan.error.value.code = 'BOOK_UNAVAILABLE'
    void c
  }
  // @ts-expect-error body is checked across the composed type
  await api.loans.loans.post({ memberId: 1, bookId: 'b-1' })
  // @ts-expect-error no such service
  await api.billing.fines.get()
}

export async function merged() {
  const api = treaty<LibraryMerged>('localhost:3000')
  const books = await api.books.get()
  ok<Eq<typeof books.data, { id: string; title: string; available: boolean }[] | null>>()
  const loan = await api.loans.post({ memberId: 'm-1', bookId: 'b-1' })
  ok<Eq<typeof loan.data, { loanId: string; title: string } | null>>()
  const s = await api.members({ id: 'm-1' }).standing.get()
  ok<Eq<IsAny<typeof s.data>, false>>()
}
