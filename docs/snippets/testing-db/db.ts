import { defineFactory, defineSeed, drizzle } from '@temenosjs/drizzle'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database } from 'temenos'

export const members = pgTable('guide_test_members', {
  id: serial('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
})

const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
  { max: 2 },
)
export const db = database(drizzleClient({ client, schema: { members } }))
export const app = createApp().use(drizzle(db))

// #region factory
// test/factories.ts
export const memberFactory = defineFactory(db, members, ({ seq, fake }) => ({
  email: fake.email(),
  name: fake.name(),
  ...(seq ? {} : {}),
}))
// #endregion factory

// #region seed
// src/database/seed.ts
export const seedMembers = defineSeed('members', async () => {
  await db.insert(members).values({ email: 'librarian@example.com', name: 'Asha' })
})
// #endregion seed

export { client }
