import { rsaSign, type ServiceAccount } from './auth'

const encoder = new TextEncoder()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

/** Percent-encodes everything but unreserved characters (RFC 3986), which includes `!'()*`. */
const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )

/** An object name in a URL path: each segment encoded, the slashes kept. */
export const encodePath = (key: string) => key.split('/').map(encode).join('/')

export interface SignOptions {
  method: 'GET' | 'PUT'
  /** `https://storage.googleapis.com`: its host is the one signed. */
  endpoint: string
  bucket: string
  key: string
  expiresIn: number
  now?: Date
}

/**
 * A V4 signed URL (`GOOG4-RSA-SHA256`), made as Google's documentation describes: a canonical request
 * of the method, path, sorted query, the `host` header and `UNSIGNED-PAYLOAD`, hashed into a string
 * to sign, signed with the service account's key and written in hex. Valid up to 7 days.
 */
export async function signedUrl(account: ServiceAccount, options: SignOptions): Promise<string> {
  if (options.expiresIn < 1 || options.expiresIn > 604_800) {
    throw new Error('a signed URL can last from 1 second to 7 days (604800 seconds)')
  }
  const url = new URL(options.endpoint)
  const now = options.now ?? new Date()
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '') // 20181026T211942Z
  const day = stamp.slice(0, 8)
  const scope = `${day}/auto/storage/goog4_request`
  const path = `/${options.bucket}/${encodePath(options.key)}`

  const query: Record<string, string> = {
    'X-Goog-Algorithm': 'GOOG4-RSA-SHA256',
    'X-Goog-Credential': `${account.client_email}/${scope}`,
    'X-Goog-Date': stamp,
    'X-Goog-Expires': String(options.expiresIn),
    'X-Goog-SignedHeaders': 'host',
  }
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((name) => `${encode(name)}=${encode(query[name] as string)}`)
    .join('&')
  const canonicalRequest = [
    options.method,
    path,
    canonicalQuery,
    `host:${url.host}\n`, // the headers, each ending in a newline, then a blank line
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const hashed = hex(
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(canonicalRequest))),
  )
  const stringToSign = ['GOOG4-RSA-SHA256', stamp, scope, hashed].join('\n')
  const signature = hex(await rsaSign(account, stringToSign))
  return `${url.protocol}//${url.host}${path}?${canonicalQuery}&X-Goog-Signature=${signature}`
}
