import { Database } from 'bun:sqlite'
import { drizzle } from '@temenosjs/drizzle/sqlite'
import { github, google, type OAuthProfile, oauth } from '@temenosjs/oauth'
import { and, eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sqlite'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import {
  createApp,
  database,
  ForbiddenException,
  type RouteGuard,
  routes,
  transaction,
} from 'temenos'

const env = { WEB_URL: 'https://app.library.example' }

// #region schema
// src/modules/members/members.schema.ts
export const members = sqliteTable('members', {
  id: text('id').primaryKey(),
  name: text('name'),
  email: text('email').unique(), // only ever a verified address
  role: text('role', { enum: ['admin', 'member'] }).notNull(),
  suspended: integer('suspended', { mode: 'boolean' }).notNull(),
})

// the Google and GitHub accounts of a member: one member can have both
export const logins = sqliteTable(
  'logins',
  {
    provider: text('provider').notNull(),
    providerId: text('provider_id').notNull(),
    memberId: text('member_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.providerId] })],
)
// #endregion schema

export const sqlite = new Database(':memory:')
export const db = database(drizzleClient(sqlite, { schema: { members, logins } }))

// #region service
// src/modules/members/members.service.ts
export const memberService = {
  /** The member behind a Google or GitHub account: found, linked by email, or created. */
  signIn(profile: OAuthProfile) {
    return transaction(async () => {
      const [login] = await db
        .select()
        .from(logins)
        .where(and(eq(logins.provider, profile.provider), eq(logins.providerId, profile.id)))
      if (login) return memberService.get(login.memberId)

      // a first sign-in with this account. Trust the email only when the provider checked it:
      // otherwise anyone could type a member's address there and get into their account
      const email = profile.emailVerified ? profile.email : undefined
      const [known] = email ? await db.select().from(members).where(eq(members.email, email)) : []
      const member = known ?? {
        id: crypto.randomUUID(),
        name: profile.name ?? null,
        email: email ?? null,
        role: 'member' as const,
        suspended: false,
      }
      if (!known) await db.insert(members).values(member)
      await db
        .insert(logins)
        .values({ provider: profile.provider, providerId: profile.id, memberId: member.id })
      return member
    })
  },

  async get(id: string) {
    const [member] = await db.select().from(members).where(eq(members.id, id))
    return member
  },
}
// #endregion service

// #region app
// src/app.ts
async function onLogin(profile: OAuthProfile) {
  const member = await memberService.signIn(profile)
  if (!member || member.suspended) return null // 403 OAUTH_REFUSED
  return { id: member.id, role: member.role } // this is `user` in every handler
}

export const app = createApp()
  .use(drizzle(db))
  .use(oauth({ providers: [google(), github()], onLogin, redirectTo: '/loans' }))
  .use(routes('/loans').get('/', ({ user }) => ({ memberId: user.id, loans: [] })))
  // #endregion app
  .use(
    routes('/fines')
      .get('/', () => [])
      .post('/', () => ({ ok: true })),
  )

// #region fresh
// src/guards/fresh-admin.ts: the cookie says who; the table says what they may do now
export const freshAdmin: RouteGuard = async ({ user }) => {
  const member = user && (await memberService.get(user.id))
  if (!member || member.suspended || member.role !== 'admin') throw new ForbiddenException()
}

export const staffRoutes = routes('/staff').get('/members', () => db.select().from(members), {
  guard: freshAdmin,
})
// #endregion fresh

// #region frontend
// src/app.ts, when the pages are on https://app.library.example and the API on
// https://api.library.example
export const splitApp = createApp({
  security: { cors: { origins: [env.WEB_URL], credentials: true } },
})
  .use(drizzle(db))
  .use(
    oauth({
      providers: [google(), github()],
      onLogin,
      baseUrl: 'https://api.library.example',
      redirectTo: '/signed-in', // always a path of the API itself
    }),
  )
  .use(routes('/signed-in', { public: true }).get('/', () => Response.redirect(env.WEB_URL, 302)))
  .use(routes('/me').get('/', ({ user }) => user))
  // #endregion frontend
  .use(staffRoutes)
