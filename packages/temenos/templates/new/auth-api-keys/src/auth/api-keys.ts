import { generateApiKey } from '@temenosjs/api-keys'
import { eq } from 'drizzle-orm'
import { db } from '../database/db'
import { apiKeys } from './api-keys.schema'

// Say once what a user is; `user` in every handler, `role` and `access` follow it.
declare module 'temenos' {
  interface AuthUser {
    role?: 'admin' | 'member'
  }
}

/** Makes a key for a user. The key is returned once and cannot be read back: only its hash is stored. */
export async function createApiKey(input: {
  userId: string
  name: string
  role?: 'admin' | 'member'
  expiresAt?: Date
}) {
  // a date that cannot be read would be stored as a key nobody can tell is expired
  if (input.expiresAt !== undefined && Number.isNaN(new Date(input.expiresAt).getTime()))
    throw new TypeError('createApiKey: expiresAt is not a valid date. Pass a Date, or leave it out.')
  const { key, hash } = generateApiKey()
  const id = crypto.randomUUID()
  await db.insert(apiKeys).values({
    id,
    name: input.name,
    keyHash: hash,
    userId: input.userId,
    role: input.role ?? null,
    expiresAt: input.expiresAt ?? null,
  })
  return { id, key }
}

/** Stops a key from working, at once. The row stays, so you can see when and for whom it was made. */
export async function revokeApiKey(id: string) {
  await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id))
}

/** What `apiKeys({ find })` calls with the hash of the key a request carried. */
export async function findApiKey(hash: string) {
  const [row] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, hash)).limit(1)
  if (!row || row.revokedAt) return null
  // note when it was last used, at most once a minute, without making the request wait for it
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    void db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, row.id))
      .catch(() => {})
  }
  return {
    user: { id: row.userId, ...(row.role && { role: row.role as 'admin' | 'member' }) },
    expiresAt: row.expiresAt,
  }
}
