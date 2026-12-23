import { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { drizzle } from '@temenosjs/drizzle/sqlite'
import { jwt, sign } from '@temenosjs/jwt'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sqlite'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createApp, database, errors, routes, t } from 'temenos'
import { hash, verify } from 'temenos/crypto'
import { Email } from 'temenos/schemas'

const env = { JWT_SECRET: 'only-for-this-example-0123456789-0123456789' }

// #region config
// src/auth/tokens.ts: one place for what a token must look like
export const tokens = {
  secret: env.JWT_SECRET,
  issuer: 'library-api', // who made the token
  audience: 'library-app', // who it is for
}
// #endregion config

// #region schema
// src/modules/auth/auth.schema.ts
export const members = sqliteTable('members', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['admin', 'member'] }).notNull(),
})

// one row per refresh token; `family` is one login on one device
export const refreshTokens = sqliteTable('refresh_tokens', {
  hash: text('hash').primaryKey(),
  family: text('family').notNull(),
  memberId: text('member_id').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  usedAt: integer('used_at', { mode: 'timestamp_ms' }),
})

export const AuthError = errors({
  WRONG_LOGIN: [401, 'The email or the password is wrong'],
  SESSION_ENDED: [401, 'Please sign in again'],
})
// #endregion schema

export const sqlite = new Database(':memory:')
export const db = database(drizzleClient(sqlite, { schema: { members, refreshTokens } }))

// #region service
// src/modules/auth/auth.service.ts
const DAY = 86_400_000
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const nobody = await hash('checked when the email is unknown')

async function issue(memberId: string, family: string) {
  const [member] = await db.select().from(members).where(eq(members.id, memberId))
  if (!member) throw AuthError.SESSION_ENDED()

  const refreshToken = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + 30 * DAY)
  await db.insert(refreshTokens).values({ hash: sha256(refreshToken), family, memberId, expiresAt })
  // the role is read again each time, so a changed role arrives with the next access token
  const claims = { sub: member.id, role: member.role }
  return { accessToken: await sign(claims, { ...tokens, expiresIn: '15m' }), refreshToken }
}

export const authService = {
  async login(email: string, password: string) {
    const [member] = await db.select().from(members).where(eq(members.email, email))
    // the same work and the same answer for an unknown email and a wrong password
    const right = await verify(password, member?.passwordHash ?? nobody)
    if (!member || !right) throw AuthError.WRONG_LOGIN()
    return issue(member.id, crypto.randomUUID())
  },
  // #endregion service

  // #region refresh
  async refresh(refreshToken: string) {
    const token = eq(refreshTokens.hash, sha256(refreshToken))
    // marked used in one statement, so two requests cannot both spend it
    const [spent] = await db
      .update(refreshTokens)
      .set({ usedAt: new Date() })
      .where(and(token, isNull(refreshTokens.usedAt), gt(refreshTokens.expiresAt, new Date())))
      .returning()
    if (spent) return issue(spent.memberId, spent.family)

    // a token that was already used is in two hands: end that login for both
    const [reused] = await db.select().from(refreshTokens).where(token)
    if (reused) await db.delete(refreshTokens).where(eq(refreshTokens.family, reused.family))
    throw AuthError.SESSION_ENDED()
  },

  async logout(refreshToken: string) {
    const token = eq(refreshTokens.hash, sha256(refreshToken))
    const [found] = await db.select().from(refreshTokens).where(token)
    if (found) await db.delete(refreshTokens).where(eq(refreshTokens.family, found.family))
  },
  // #endregion refresh
}

// #region routes
// src/modules/auth/auth.routes.ts: these are how people log in, so they are public
const Tokens = t.Object({ accessToken: t.String(), refreshToken: t.String() })
const Refresh = t.Object({ refreshToken: t.String({ maxLength: 100 }) })

export const authRoutes = routes('/auth', { public: true, tag: 'Auth', errors: AuthError })
  .post('/login', ({ body }) => authService.login(body.email, body.password), {
    body: t.Object({ email: Email(), password: t.String({ maxLength: 200 }) }),
    response: Tokens,
    rateLimit: { max: 10, per: '15m' },
  })
  .post('/refresh', ({ body }) => authService.refresh(body.refreshToken), {
    body: Refresh,
    response: Tokens,
  })
  .post('/logout', ({ body }) => authService.logout(body.refreshToken), { body: Refresh })
// #endregion routes

// #region use
// src/modules/members/members.routes.ts
export const memberRoutes = routes('/members')
  .get('/me', ({ user }) => ({ id: user.id, role: user.role }))
  .get('/', () => db.select({ id: members.id, email: members.email }).from(members), {
    role: 'admin',
  })
// #endregion use

// #region app
// src/app.ts
export const app = createApp().use(drizzle(db)).use(jwt(tokens)).use(authRoutes).use(memberRoutes)
// #endregion app
