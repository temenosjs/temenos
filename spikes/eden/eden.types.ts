import { treaty } from '@elysiajs/eden'
import type { App } from './factories'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const api = treaty<App>('localhost')

async function check() {
  // routes() factory
  const list = await api.bookings.get()
  ok<Eq<IsAny<typeof list.data>, false>>()
  ok<Eq<typeof list.data, { id: number; slot: string }[] | null>>()

  const one = await api.bookings({ id: '1' }).get()
  ok<Eq<typeof one.data, { id: number; slot: string } | null>>()

  const created = await api.bookings.post({ slot: 's' })
  ok<Eq<typeof created.data, { id: number; slot: string } | null>>()
  // @ts-expect-error wrong body type
  await api.bookings.post({ slot: 1 })
  // @ts-expect-error unknown route
  await api.nothing.get()

  // resource()-style generic factory, plus an extra route chained after it
  const insts = await api.instructors.get()
  ok<Eq<IsAny<typeof insts.data>, false>>()
  ok<Eq<typeof insts.data, { id: number; name: string }[] | null>>()
  const mk = await api.instructors.post({ name: 'n' })
  ok<Eq<typeof mk.data, { id: number; name: string } | null>>()
  // @ts-expect-error wrong body type
  await api.instructors.post({ name: 1 })
  const deact = await api.instructors({ id: '1' }).deactivate.post()
  ok<Eq<typeof deact.data, { ok: boolean; id: string } | null>>()
}
void check
