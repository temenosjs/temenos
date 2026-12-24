import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { type AuthUser, type RequestContext, rootContext } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { registerSecretValue } from '../logger/redact'
import { TENANT_ID } from '../tenant/validate'

/** The header a service call carries its token in. */
export const SERVICE_TOKEN_HEADER = 'x-service-token'
/** How long a token is valid. Calls are short; a stolen token is useless soon after. */
export const TOKEN_LIFETIME_SECONDS = 60
/** The longest lifetime a received token may claim (MICROSERVICES §7: at most 5 minutes). */
const MAX_LIFETIME_SECONDS = 300
/** Clocks of two machines may differ this much. */
const SKEW_SECONDS = 30
const MIN_SECRET_LENGTH = 32

const CURRENT = 'SERVICE_SECRET'
const PREVIOUS = 'SERVICE_SECRET_PREVIOUS'

/** What a service token says. */
export interface ServiceClaims {
  /** The calling service. */
  iss: string
  /** The service the token is for. */
  aud: string
  iat: number
  exp: number
  /** The user the caller acts for, `null` for the service's own work (a job, a startup task). */
  usr: AuthUser | null
  /**
   * `true` for a request from outside the system passed on by the caller (a gateway): the callee
   * takes the user from it, but treats it as an outside call, so its internal routes refuse it.
   */
  edg?: true
  /** The tenant the caller works for (`createApp({ tenant })`), when it has one: the callee takes it. */
  tnt?: string
  /**
   * The API key the user logged in with (`@temenosjs/api-keys`), when they used one: the callee puts
   * it back on the user, so `requireScope()` and `currentApiKey()` see the same key there.
   */
  key?: Record<string, unknown>
}

/**
 * Where `@temenosjs/api-keys` keeps the key a user logged in with: a non-enumerable property, so a
 * copy of the user (and the `usr` claim) drops it. The token carries it on its own (`key`).
 */
export const API_KEY_OF_USER = Symbol.for('temenos.apiKey')

/** The API key info on a user object, or `undefined`. */
function apiKeyInfo(user: AuthUser | null): Record<string, unknown> | undefined {
  const info = (user as { [API_KEY_OF_USER]?: unknown } | null)?.[API_KEY_OF_USER]
  return info && typeof info === 'object' ? (info as Record<string, unknown>) : undefined
}

/**
 * The user of a token, with its API key put back where `@temenosjs/api-keys` reads it. Without
 * this, a key limited to some scopes would pass every `requireScope()` of the next service.
 */
export function userOfClaims(claims: ServiceClaims): AuthUser | null {
  if (!claims.usr) return null
  if (!claims.key) return claims.usr
  const user = { ...claims.usr }
  Object.defineProperty(user, API_KEY_OF_USER, {
    value: Object.freeze({
      ...claims.key,
      scopes: Object.freeze([...((claims.key.scopes as string[] | undefined) ?? [])]),
    }),
    enumerable: false,
  })
  return user
}

let cached: { raw: string; secrets: readonly Buffer[] } | undefined

/**
 * The shared system secret first, then previous ones still accepted while they are rotated out.
 * Empty when `SERVICE_SECRET` is not set. Read from the environment, parsed once per value.
 */
export function serviceSecrets(): readonly Buffer[] {
  const current = process.env[CURRENT] ?? ''
  const previous = process.env[PREVIOUS] ?? ''
  const raw = `${current}\n${previous}`
  if (cached?.raw === raw) return cached.secrets
  const list = [current, ...previous.split(',')].map((s) => s.trim()).filter(Boolean)
  for (const [index, value] of list.entries()) {
    if (value.length < MIN_SECRET_LENGTH) {
      throw new TemenosConfigError(
        `${index === 0 ? CURRENT : PREVIOUS} must be at least ${MIN_SECRET_LENGTH} characters. Generate one with: openssl rand -base64 32`,
      )
    }
    registerSecretValue(value)
  }
  const secrets = current.trim() ? list.map((value) => Buffer.from(value)) : []
  cached = { raw, secrets }
  return secrets
}

const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url')
const HEADER = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))

const sign = (input: string, secret: Buffer) => createHmac('sha256', secret).update(input).digest()

/** A token for one call from `from` to `to`, acting for `user`. A compact HS256 JWT. */
export function signServiceToken(
  claims: {
    from: string
    to: string
    user: AuthUser | null
    edge?: boolean
    tenant?: string | null
  },
  secret: Buffer,
  now = Math.floor(Date.now() / 1000),
): string {
  const key = apiKeyInfo(claims.user)
  const payload: ServiceClaims = {
    iss: claims.from,
    aud: claims.to,
    iat: now,
    exp: now + TOKEN_LIFETIME_SECONDS,
    usr: claims.user,
    ...(claims.edge ? { edg: true as const } : {}),
    ...(claims.tenant ? { tnt: claims.tenant } : {}),
    ...(key ? { key } : {}),
  }
  const input = `${HEADER}.${base64url(JSON.stringify(payload))}`
  return `${input}.${base64url(sign(input, secret))}`
}

/** Why a token was refused. */
export type TokenProblem = 'malformed' | 'signature' | 'expired' | 'audience'

/**
 * Checks a token's signature with each accepted secret, its times and its audience. Returns the
 * claims, or why it was refused.
 */
export function verifyServiceToken(
  token: string,
  audience: string,
  secrets: readonly Buffer[],
  now = Math.floor(Date.now() / 1000),
): ServiceClaims | TokenProblem {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== HEADER) return 'malformed'
  const [head, body, signature] = parts as [string, string, string]
  const given = Buffer.from(signature, 'base64url')
  const input = `${head}.${body}`
  const valid = secrets.some((secret) => {
    const expected = sign(input, secret)
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
  if (!valid) return 'signature'
  let claims: ServiceClaims
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ServiceClaims
  } catch {
    return 'malformed'
  }
  if (
    typeof claims !== 'object' ||
    claims === null ||
    typeof claims.iss !== 'string' ||
    typeof claims.aud !== 'string' ||
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number' ||
    (claims.usr !== null &&
      (typeof claims.usr !== 'object' || typeof claims.usr?.id !== 'string')) ||
    (claims.edg !== undefined && claims.edg !== true) ||
    (claims.tnt !== undefined && (typeof claims.tnt !== 'string' || !TENANT_ID.test(claims.tnt))) ||
    (claims.key !== undefined &&
      (typeof claims.key !== 'object' ||
        claims.key === null ||
        claims.usr === null ||
        !Array.isArray(claims.key.scopes) ||
        !claims.key.scopes.every((scope) => typeof scope === 'string')))
  ) {
    return 'malformed'
  }
  if (claims.exp - claims.iat > MAX_LIFETIME_SECONDS) return 'expired'
  if (claims.exp + SKEW_SECONDS < now || claims.iat - SKEW_SECONDS > now) return 'expired'
  if (claims.aud !== audience) return 'audience'
  return claims
}

/** The calling service of a request that came with a valid token, by the request's own context. */
const callers = new WeakMap<RequestContext, string>()

/** Notes which service made this request (its token was checked). */
export function setCaller(context: RequestContext, service: string): void {
  callers.set(rootContext(context), service)
}

/** The service that made this request, or `null` for a request without a valid service token. */
export function callerOf(context: RequestContext | undefined): string | null {
  return (context && callers.get(rootContext(context))) ?? null
}

/** The header of a broker message that carries its acting user, signed (MICROSERVICES §7, ADR-116). */
export const MESSAGE_USER_HEADER = 'temenos-user'

/**
 * Signs the acting user of a message: `<base64url(user)>.<HMAC(messageId.user)>` with the system
 * secret. Bound to the message id, so it cannot be moved to another message; it does not expire,
 * because a message can wait in a queue for days.
 */
export function signMessageUser(messageId: string, user: AuthUser, secret: Buffer): string {
  const body = base64url(JSON.stringify(user))
  return `${body}.${base64url(sign(`${messageId}.${body}`, secret))}`
}

/** The user of a message's `temenos-user` header, if any accepted secret signed it; else `null`. */
export function verifyMessageUser(
  messageId: string,
  header: string,
  secrets: readonly Buffer[],
): AuthUser | null {
  const [body, signature, extra] = header.split('.')
  if (!body || !signature || extra !== undefined) return null
  const given = Buffer.from(signature, 'base64url')
  const valid = secrets.some((secret) => {
    const expected = sign(`${messageId}.${body}`, secret)
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
  if (!valid) return null
  try {
    const user = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AuthUser
    return user && typeof user === 'object' && typeof user.id === 'string' ? user : null
  } catch {
    return null
  }
}

/** The header of a broker message that carries its tenant, signed (ADR-121). */
export const MESSAGE_TENANT_HEADER = 'temenos-tenant'

/**
 * Signs the tenant of a message: `<tenant>.<HMAC(messageId.tenant:<tenant>)>` with the system
 * secret, bound to the message id like the user (and never valid as a user signature).
 */
export function signMessageTenant(messageId: string, tenant: string, secret: Buffer): string {
  return `${tenant}.${base64url(sign(`${messageId}.tenant:${tenant}`, secret))}`
}

/**
 * The tenant of a message's `temenos-tenant` header when an accepted secret signed it; `false` when
 * the header is there but does not check (the message must not run as no tenant or another one).
 */
export function verifyMessageTenant(
  messageId: string,
  header: string,
  secrets: readonly Buffer[],
): string | false {
  const [tenant, signature, extra] = header.split('.')
  if (!tenant || !signature || extra !== undefined || !TENANT_ID.test(tenant)) return false
  const given = Buffer.from(signature, 'base64url')
  const valid = secrets.some((secret) => {
    const expected = sign(`${messageId}.tenant:${tenant}`, secret)
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
  return valid ? tenant : false
}

/**
 * JSON with the keys of every object sorted, so the same data always gives the same text whatever
 * order a store keeps the keys in. Values are written as `JSON.stringify` writes them.
 */
function canonicalJson(input: unknown): string {
  let value = input
  if (value !== null && typeof value === 'object') {
    const toJSON = (value as { toJSON?: unknown }).toJSON
    if (typeof toJSON === 'function') value = toJSON.call(value)
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const node = value as Record<string, unknown>
  const kept = (key: string) => {
    const kind = typeof node[key]
    return kind !== 'undefined' && kind !== 'function' && kind !== 'symbol'
  }
  return `{${Object.keys(node)
    .filter(kept)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(node[key])}`)
    .join(',')}}`
}

const jobInput = (job: string, tenant: string, payload: unknown) =>
  `job:${JSON.stringify([job, tenant])}:${createHash('sha256').update(canonicalJson(payload)).digest('hex')}`

/**
 * Signs the tenant a job was added in, together with the job's name and its payload, with the
 * system secret: the stored tenant then cannot be changed, or moved to another job or payload,
 * without the secret. It does not expire, because a job can wait for a long time. (A job has no
 * id before the queue stores it, so the signature is not bound to one stored copy.)
 */
export function signJobTenant(
  job: string,
  tenant: string,
  payload: unknown,
  secret: Buffer,
): string {
  return `v1.${base64url(sign(jobInput(job, tenant, payload), secret))}`
}

/** Whether an accepted secret made `signature` for this job name, tenant and payload. */
export function verifyJobTenant(
  job: string,
  tenant: string,
  payload: unknown,
  signature: string,
  secrets: readonly Buffer[],
): boolean {
  const [version, mac, extra] = signature.split('.')
  if (version !== 'v1' || !mac || extra !== undefined) return false
  const given = Buffer.from(mac, 'base64url')
  const input = jobInput(job, tenant, payload)
  return secrets.some((secret) => {
    const expected = sign(input, secret)
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
}

/** The header of a broker message that carries the signature of the message itself. */
export const MESSAGE_SIGNATURE_HEADER = 'temenos-signature'

/** The parts of a message its signature covers: what it is, the request it belongs to, its content. */
export interface SignedMessageParts {
  id: string
  topic: string
  type: string
  requestId: string | null
  payload: unknown
}

const messageInput = (message: SignedMessageParts) =>
  `message:${JSON.stringify([message.id, message.topic, message.type, message.requestId])}:${createHash(
    'sha256',
  )
    .update(canonicalJson(message.payload))
    .digest('hex')}`

/**
 * Signs a message with the system secret: its id, topic, type, request id and payload. A service
 * that holds the secret then knows another service of the system published the message as it is,
 * which is what lets a message answer a saga step. It does not expire: a message can wait for days.
 */
export function signMessage(message: SignedMessageParts, secret: Buffer): string {
  return `v1.${base64url(sign(messageInput(message), secret))}`
}

/** Whether an accepted secret made `header` for this message. */
export function verifyMessage(
  message: SignedMessageParts,
  header: string,
  secrets: readonly Buffer[],
): boolean {
  const [version, mac, extra] = header.split('.')
  if (version !== 'v1' || !mac || extra !== undefined) return false
  const given = Buffer.from(mac, 'base64url')
  const input = messageInput(message)
  return secrets.some((secret) => {
    const expected = sign(input, secret)
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
}
