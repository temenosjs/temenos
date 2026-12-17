// services/members/src/modules/members/members.service.ts
import { MemberJoined } from '@library/contracts'
import { sign } from '@temenosjs/jwt'
import { eq } from 'drizzle-orm'
import { emit, type Static, transaction } from 'temenos'
import { hash, verify } from 'temenos/crypto'
import { env } from '../../config/env'
import { db } from '../../database/db'
import { fineService } from '../fines/fines.service'
import { type Join, type Login, MemberError, members } from './members.schema'

// #region service
export const memberService = {
  join(input: Static<typeof Join>) {
    return transaction(async () => {
      const passwordHash = await hash(input.password)
      const [member] = await db
        .insert(members)
        .values({ name: input.name, email: input.email.toLowerCase(), passwordHash })
        .onConflictDoNothing()
        .returning()
      if (!member) throw MemberError.EMAIL_TAKEN()
      emit(MemberJoined, { memberId: member.id, name: member.name, email: member.email })
      return { id: member.id, name: member.name, email: member.email }
    })
  },

  async login(input: Static<typeof Login>) {
    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.email, input.email.toLowerCase()))
    if (!member || !(await verify(input.password, member.passwordHash))) {
      throw MemberError.WRONG_LOGIN()
    }
    const claims = { sub: member.id, role: member.role }
    return { token: await sign(claims, { privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' }) }
  },

  async get(id: string) {
    const [member] = await db.select().from(members).where(eq(members.id, id))
    if (!member) throw MemberError.NOT_FOUND()
    return { id: member.id, name: member.name, email: member.email }
  },

  // asked by the loans service before it lends a book
  async standing(id: string) {
    await memberService.get(id)
    // another module of this service: import its service and call it
    const unpaidFines = await fineService.unpaidTotal(id)
    return { canBorrow: unpaidFines === 0, unpaidFines }
  },
}
// #endregion service
