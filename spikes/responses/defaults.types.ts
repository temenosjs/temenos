import { treaty } from '@elysiajs/eden'
import { Elysia, t } from 'elysia'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const app = new Elysia().get('/g', () => ({ at: new Date(0) }), {
  response: t.Object({ at: t.Date() }),
})
const api = treaty<typeof app>('localhost')
async function check() {
  const r = await api.g.get()
  // Eden types a t.Date() field as Date (Eden revives ISO strings at runtime)
  ok<Eq<typeof r.data, { at: Date } | null>>()
}
void check
