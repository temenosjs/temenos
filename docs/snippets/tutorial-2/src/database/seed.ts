// #region seed
// src/database/seed.ts: `tmn db seed` makes the first admin; running it twice changes nothing
import { defineSeed } from '@temenosjs/drizzle'
import { eq } from 'drizzle-orm'
import { members } from '../modules/members/members.schema'
import { membersService } from '../modules/members/members.service'
import { db } from './db'

export const firstAdmin = defineSeed('first admin', async () => {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase()
  const password = process.env.ADMIN_PASSWORD
  if (!email || !password) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD to seed the admin')
  const [found] = await db.select().from(members).where(eq(members.email, email))
  if (!found) await membersService.register({ email, password }, 'admin')
})
// #endregion seed
