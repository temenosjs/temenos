// What people do on the dashboard, in the app's audit log when it keeps one (ADR-167).
import { audit, Database, provider, transaction } from 'temenos'
import type { AuthContext, Row } from './context'
import { userFields } from './describe'

/** Whether the app gave its database plugin a table for the audit log. */
export function keepsAuditLog(): boolean {
  try {
    return provider(Database).audit !== undefined
  } catch {
    // no database plugin: Better Auth has a connection of its own
    return false
  }
}

/** The entry says when by itself. */
const WHEN = new Set(['createdAt', 'updatedAt'])
/** Free text and dates that say why and how long, not who someone is. */
const ABOUT_THE_ACCOUNT = new Set(['role', 'banReason', 'banExpires'])

/**
 * The fields the dashboard shows, and which of them hold personal data. Those are only named in the
 * log, which outlives the user: every field but yes/no, choices, the role and the ban.
 */
function auditedFields(context: AuthContext) {
  const fields = userFields(context).filter(({ name }) => !WHEN.has(name))
  return {
    names: fields.map(({ name }) => name),
    hide: fields
      .filter(({ name, type }) => {
        return type !== 'boolean' && type !== 'choice' && !ABOUT_THE_ACCOUNT.has(name)
      })
      .map(({ name }) => name),
  }
}

export interface Done {
  action: string
  operatorId: string
  /** Whom it was done to. Left out for a new user, whose id `work` resolves with. */
  userId?: string
  meta?: Record<string, unknown>
}

const target = (id: string) => ({ target: { type: 'user', id } })

/**
 * Runs a change and records it in one transaction, with the user's fields before and after. An
 * entry that cannot be written takes the change back.
 */
export async function recordChange<T>(
  context: AuthContext,
  { action, operatorId, userId, meta }: Done,
  work: () => Promise<T>,
): Promise<T> {
  if (!keepsAuditLog()) return work()
  const { names, hide } = auditedFields(context)
  const read = async (id: string) => {
    const user = await context.internalAdapter.findUserById(id)
    return user && (Object.fromEntries(names.map((name) => [name, user[name] ?? null])) as Row)
  }
  return transaction(async () => {
    const before = userId === undefined ? null : await read(userId)
    const result = await work()
    const id = userId ?? String(result)
    const after = await read(id)
    const same = Bun.deepEquals(before, after)
    // saved as it was: nothing to tell
    if (same && action === 'user.updated') return result
    await audit.record(action, {
      actorId: operatorId,
      ...target(id),
      ...(same ? {} : { before, after }),
      hide,
      ...(meta && Object.keys(meta).length > 0 && { meta }),
    })
    return result
  })
}

/** Records something that changed no user: a download, a mail. */
export async function recordEvent({ action, operatorId, userId }: Done): Promise<void> {
  if (!keepsAuditLog()) return
  await audit.record(action, { actorId: operatorId, ...(userId ? target(userId) : {}) })
}

/**
 * Serves Better Auth's "sign in as this user" and records who did it. The page calls that endpoint
 * itself, because it answers with the cookies; the answer names both people.
 */
export async function recordSignInAs(serve: () => Promise<Response>): Promise<Response> {
  if (!keepsAuditLog()) return serve()
  return transaction(async () => {
    const response = await serve()
    if (!response.ok) return response
    const { user, session } = (await response.clone().json()) as { user: Row; session: Row }
    await audit.record('user.signed_in_as', {
      actorId: String(session.impersonatedBy),
      ...target(String(user.id)),
    })
    return response
  })
}
