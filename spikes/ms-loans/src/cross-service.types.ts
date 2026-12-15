// Type assertions: service B's App type, imported from another workspace package, is exact.
import { catalog, members } from './app'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

export async function checks() {
  const list = await catalog.books.get()
  ok<Eq<IsAny<typeof list.data>, false>>()
  ok<Eq<typeof list.data, { id: string; title: string; available: boolean }[] | null>>()

  const one = await catalog.books({ id: 'b-1' }).get()
  if (one.error) {
    // the callee's declared error codes come through, exact (plus the framework's own codes)
    if (one.error.status === 404) {
      const code = one.error.value.code
      ok<Eq<IsAny<typeof code>, false>>()
      const nf: typeof code = 'NOT_FOUND'
      void nf
      // @ts-expect-error not one of catalog's codes
      const bad: typeof code = 'NOPE'
      void bad
    }
  } else {
    ok<Eq<typeof one.data.title, string>>()
  }

  const w = await catalog.books({ id: 'b-2' }).withdraw.post()
  ok<Eq<IsAny<typeof w.data>, false>>()

  const s = await members.members({ id: 'm-1' }).standing.get()
  ok<Eq<typeof s.data, { memberId: string; canBorrow: boolean; finesDue: number } | null>>()

  // @ts-expect-error unknown route on another service
  await catalog.loans.get()
  // @ts-expect-error members has no POST on standing
  await members.members({ id: 'm-1' }).standing.post()
}
