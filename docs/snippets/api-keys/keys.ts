import { Database } from 'bun:sqlite'
import { apiKeyOf, apiKeys, currentApiKey, generateApiKey, requireScope } from '@temenosjs/api-keys'
import { drizzle } from '@temenosjs/drizzle/sqlite'
import { jwt } from '@temenosjs/jwt'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sqlite'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import {
  cache,
  createApp,
  database,
  ForbiddenException,
  NotFoundException,
  type RouteGuard,
  routes,
  t,
} from 'temenos'

const env = { JWT_SECRET: 'only-for-this-example-0123456789-0123456789' }

// #region schema
// src/auth/api-keys.schema.ts
const time = (name: string) => integer(name, { mode: 'timestamp_ms' })

export const apiKeyRows = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  start: text('start').notNull(), // 'sk_live_h7Qd', to recognise a key in a list
  keyHash: text('key_hash').notNull().unique(),
  userId: text('user_id').notNull(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: time('created_at').notNull(),
  expiresAt: time('expires_at'),
  revokedAt: time('revoked_at'),
})
// #endregion schema

export const sqlite = new Database(':memory:')
export const db = database(drizzleClient(sqlite, { schema: { apiKeyRows } }))

// #region service
// src/auth/api-keys.service.ts
const DAY = 86_400_000
const live = isNull(apiKeyRows.revokedAt)

export const apiKeyService = {
  async create(userId: string, input: { name: string; scopes: string[]; days?: number }) {
    const { key, hash } = generateApiKey('sk_live')
    const row = {
      id: crypto.randomUUID(),
      name: input.name,
      start: key.slice(0, 12),
      keyHash: hash,
      userId,
      scopes: input.scopes,
      createdAt: new Date(),
      expiresAt: input.days ? new Date(Date.now() + input.days * DAY) : null,
    }
    await db.insert(apiKeyRows).values(row)
    return { id: row.id, name: row.name, key } // the only time `key` leaves the server
  },

  list(userId: string) {
    const { id, name, start, scopes, expiresAt } = apiKeyRows
    return db
      .select({ id, name, start, scopes, expiresAt })
      .from(apiKeyRows)
      .where(and(eq(apiKeyRows.userId, userId), live))
      .orderBy(desc(apiKeyRows.createdAt))
  },

  async revoke(userId: string, id: string) {
    const [row] = await db
      .update(apiKeyRows)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeyRows.id, id), eq(apiKeyRows.userId, userId), live))
      .returning()
    // someone else's key looks the same as a missing one
    if (!row) throw new NotFoundException(`API key ${id} not found`)
  },

  /** What the plugin calls with the hash of the key a request carried. */
  async find(hash: string) {
    const [row] = await db.select().from(apiKeyRows).where(eq(apiKeyRows.keyHash, hash))
    if (!row || row.revokedAt) return null
    return {
      user: { id: row.userId, role: 'member' as const },
      id: row.id,
      scopes: row.scopes,
      expiresAt: row.expiresAt,
    }
  },
}
// #endregion service

// #region manage
// src/auth/api-keys.routes.ts
/** A leaked key must not be able to make more keys: only a signed-in person may. */
const peopleOnly: RouteGuard = ({ user }) => {
  if (apiKeyOf(user)) throw new ForbiddenException('Sign in to manage API keys')
}
const Scope = t.Union([t.Literal('loans:read'), t.Literal('loans:write')])

export const apiKeyRoutes = routes('/api-keys', { tag: 'API keys', guard: peopleOnly })
  .get('/', ({ user }) => apiKeyService.list(user.id))
  .post('/', ({ user, body }) => apiKeyService.create(user.id, body), {
    body: t.Object({
      name: t.String({ minLength: 1, maxLength: 80 }),
      scopes: t.Array(Scope, { minItems: 1 }),
      days: t.Optional(t.Integer({ minimum: 1, maximum: 365 })),
    }),
  })
  .delete('/:id', ({ user, params }) => apiKeyService.revoke(user.id, params.id))
// #endregion manage

// #region scopes
// src/modules/loans/loans.routes.ts
export const loanRoutes = routes('/loans')
  .get('/', ({ user }) => [{ id: 1, memberId: user.id }], { guard: requireScope('loans:read') })
  .post(
    '/',
    ({ body, user }) => ({ ...body, memberId: user.id, by: currentApiKey()?.id ?? null }),
    {
      guard: requireScope('loans:write'),
      body: t.Object({ bookId: t.Integer() }),
    },
  )
// #endregion scopes

// #region app
// src/app.ts: people sign in with a token, programs with a key
export const app = createApp()
  .use(drizzle(db))
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(apiKeys({ find: apiKeyService.find, prefix: 'sk_live' }))
  .use(apiKeyRoutes)
  .use(loanRoutes)
// #endregion app

// #region limit
export const limited = createApp({
  security: {
    rateLimit: [
      { max: 600, per: '1m' }, // each client address
      { max: 100, per: '1m', by: 'apiKey' }, // each key, wherever it is used from
    ],
  },
})
  // #endregion limit
  .use(drizzle(db))
  .use(apiKeys({ find: apiKeyService.find, prefix: 'sk_live' }))
  .use(loanRoutes)

// #region cache
const cached = (hash: string) => `api-key:${hash}`

export const findCached = (hash: string) =>
  cache.wrap(
    cached(hash),
    async () => {
      const found = await apiKeyService.find(hash)
      // the cache holds JSON, so a Date would come back as text: keep the time as a number.
      // `undefined` is not cached, so a stream of made-up keys does not fill the cache
      return found ? { ...found, expiresAt: found.expiresAt?.getTime() ?? null } : undefined
    },
    { ttl: '30s' },
  )

/** Call this when a key is revoked, or it works for up to 30 seconds more. */
export const forget = (hash: string) => cache.delete(cached(hash))
// #endregion cache

export const cachedApp = createApp()
  .use(drizzle(db))
  .use(apiKeys({ find: findCached, prefix: 'sk_live' }))
  .use(loanRoutes)
