import { realtime } from 'temenos'

/** Routes of Better Auth after which the caller's own open connections are closed. */
const OWN = [
  '/sign-out',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/multi-session/revoke',
  '/change-password',
  '/delete-user',
]
/** Admin routes that end or change the login of the user named in the body (`userId`). */
const OTHERS = [
  '/admin/ban-user',
  '/admin/remove-user',
  '/admin/revoke-user-sessions',
  '/admin/set-role',
  '/admin/set-user-password',
]

type Warn = (message: string, fields: Record<string, unknown>) => void

/**
 * Closes the user's open WebSockets and streams on every instance (`realtime.disconnect`). An open
 * connection is not asked for its login again, so this is what makes a sign-out, a ban or a new
 * role reach it; the client connects again and passes the login like any new connection. A failure
 * is logged and never fails the action itself.
 */
export async function endConnections(userId: unknown, warn?: Warn): Promise<void> {
  if (typeof userId !== 'string' || userId === '') return
  try {
    await realtime.disconnect({ userId })
  } catch (error) {
    warn?.('better-auth: could not close the open connections of a user', { userId, err: error })
  }
}

/**
 * Answers a Better Auth request and, when it ended or changed a login (sign-out, sessions
 * revoked, a ban, a role change, a removed user), closes that user's open connections.
 */
export async function endingConnections(
  request: Request,
  answer: () => Promise<Response>,
  sessionUser: () => Promise<unknown>,
  warn?: Warn,
): Promise<Response> {
  if (request.method !== 'POST') return answer()
  const path = new URL(request.url).pathname.replace(/\/+$/, '')
  const own = OWN.some((route) => path.endsWith(route))
  const others = !own && OTHERS.some((route) => path.endsWith(route))
  if (!own && !others) return answer()
  let userId: unknown
  try {
    if (own) userId = await sessionUser()
    else userId = ((await request.clone().json()) as { userId?: unknown } | null)?.userId
  } catch {
    // nobody is logged in, or the body is not JSON: Better Auth answers, there is nobody to close
  }
  const response = await answer()
  if (response.ok) await endConnections(userId, warn)
  return response
}
