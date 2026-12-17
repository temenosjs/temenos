// #region service
// src/modules/members/members.service.ts
import { sign } from '@temenosjs/jwt'
import { eq } from 'drizzle-orm'
import type { Static } from 'temenos'
import { hash, verify } from 'temenos/crypto'
import { env } from '../../config/env'
import { db } from '../../database/db'
import { type Credentials, MemberError, members } from './members.schema'

type Input = Static<typeof Credentials>

export const membersService = {
  async register({ email, password }: Input, role: 'admin' | 'member' = 'member') {
    // a second sign-up with the same email answers 409 DUPLICATE on its own
    const [member] = await db
      .insert(members)
      .values({ email, passwordHash: await hash(password), role })
      .returning({ id: members.id, email: members.email })
    return member as { id: number; email: string }
  },

  async login({ email, password }: Input) {
    const [member] = await db.select().from(members).where(eq(members.email, email))
    if (!member || !(await verify(password, member.passwordHash))) throw MemberError.INVALID_LOGIN()
    // `sub` becomes user.id and `role` becomes user.role in every handler
    const claims = { sub: String(member.id), role: member.role }
    return { token: await sign(claims, { secret: env.JWT_SECRET, expiresIn: '1h' }) }
  },
}
// #endregion service
