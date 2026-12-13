import { createHmac, timingSafeEqual } from 'node:crypto'

/** `base64url(json).base64url(hmac)`: tamper-proof, not secret (the payload is readable). */
export function seal(payload: unknown, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}

/** The payload of a sealed value, or `null` when it was altered, malformed or has expired (`exp`, ms). */
export function unseal<T extends { exp: number }>(
  value: string | undefined,
  secret: string,
): T | null {
  if (!value) return null
  const [body, signature] = value.split('.')
  if (!body || !signature) return null
  const expected = createHmac('sha256', secret).update(body).digest()
  const given = Buffer.from(signature, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T
    return typeof payload.exp === 'number' && payload.exp > Date.now() ? payload : null
  } catch {
    return null
  }
}

/** The value of one cookie of a request. */
export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie')
  if (!header) return undefined
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=')
  }
  return undefined
}

export interface CookieOptions {
  path: string
  /** Seconds; `0` removes the cookie. */
  maxAge: number
  secure: boolean
}

export function setCookie(name: string, value: string, o: CookieOptions): string {
  return `${name}=${value}; Path=${o.path}; Max-Age=${o.maxAge}; HttpOnly; SameSite=Lax${o.secure ? '; Secure' : ''}`
}
