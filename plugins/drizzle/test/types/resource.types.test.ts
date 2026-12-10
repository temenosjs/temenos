// Eden types must survive resource() (DESIGN §2.4, ADR-003). Compile-time only: each
// `@ts-expect-error` below stops compiling the moment the type becomes `any`, because `any` is
// assignable to anything and the expected error disappears.
import { treaty } from '@elysiajs/eden'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp } from 'temenos'
import { resource } from '../../src/resource'

const notes = pgTable('ty_notes', {
  id: serial('id').primaryKey(),
  body: text('body').notNull(),
})

const full = createApp().use(resource(notes, { prefix: '/notes' }))
const client = treaty<typeof full>('localhost')

export async function typeChecks() {
  const page = await client.notes.get({ query: {} })
  const total: number | undefined = page.data?.meta.total
  const body: string | undefined = page.data?.data[0]?.body
  const id: number | undefined = page.data?.data[0]?.id
  // @ts-expect-error the list is a page of notes, never `any`
  const notAnyList: number = page.data

  const one = await client.notes({ id: 1 }).get()
  const title: string | undefined = one.data?.body
  // @ts-expect-error one note is an object, never `any`
  const notAnyOne: number = one.data

  const made = await client.notes.post({ body: 'new' })
  // @ts-expect-error the created note is an object, never `any`
  const notAnyMade: number = made.data

  // KNOWN GAP (ADR-031): the request body of `create`/`update` types as `unknown`. The schema is
  // right at run time (`required: ['body']`, proven in resource.test.ts), but the conditional type
  // that picks it stays deferred while the table is generic, so Elysia cannot read it. Responses,
  // path params and the query are all typed, as the checks above pin.
  await client.notes.post({ body: 'new' })

  return { total, body, id, title, notAnyList, notAnyOne, notAnyMade }
}
