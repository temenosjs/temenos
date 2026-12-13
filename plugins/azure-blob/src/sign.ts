import { createHmac } from 'node:crypto'

/** The service version sent with every request and used for shared access signatures (SAS). */
export const API_VERSION = '2022-11-02'

/** An object name in a URL path: each segment encoded, the slashes kept. */
export const encodePath = (name: string) => name.split('/').map(encodeURIComponent).join('/')

const hmac = (key: string, text: string) =>
  createHmac('sha256', Buffer.from(key, 'base64')).update(text, 'utf8').digest('base64')

export interface Account {
  name: string
  /** The account key, base64, as the portal shows it. */
  key: string
}

/**
 * The `Authorization` header of a request (Shared Key): HMAC-SHA256, with the base64-decoded account
 * key, of the verb, the standard headers, the sorted `x-ms-*` headers and the canonical resource.
 */
export function sharedKey(
  account: Account,
  request: {
    method: string
    url: URL
    headers: Record<string, string>
    contentLength: number
  },
): string {
  const h = (name: string) => request.headers[name] ?? ''
  const canonicalHeaders = Object.keys(request.headers)
    .filter((name) => name.startsWith('x-ms-'))
    .sort()
    .map((name) => `${name}:${(request.headers[name] ?? '').replace(/\s+/g, ' ').trim()}\n`)
    .join('')
  // `/account` + the path as sent (an emulator's path already starts with the account, so it shows twice)
  const query = [...request.url.searchParams.keys()]
    .map((name) => name.toLowerCase())
    .sort()
    .filter((name, i, all) => all.indexOf(name) === i)
    .map((name) => `\n${name}:${request.url.searchParams.getAll(name).sort().join(',')}`)
    .join('')
  const canonicalResource = `/${account.name}${request.url.pathname}${query}`
  const stringToSign = [
    request.method.toUpperCase(),
    h('content-encoding'),
    h('content-language'),
    request.contentLength === 0 ? '' : String(request.contentLength),
    h('content-md5'),
    h('content-type'),
    '', // Date: empty because x-ms-date is sent
    h('if-modified-since'),
    h('if-match'),
    h('if-none-match'),
    h('if-unmodified-since'),
    h('range'),
    `${canonicalHeaders}${canonicalResource}`,
  ].join('\n')
  return `SharedKey ${account.name}:${hmac(account.key, stringToSign)}`
}

/** A service SAS link to one blob: read (`r`) to download, create and write (`cw`) to upload. */
export function sasUrl(
  account: Account,
  options: {
    /** The blob's URL without a query. */
    url: URL
    container: string
    name: string
    permissions: 'r' | 'cw'
    expiresIn: number
    now?: Date
  },
): string {
  const expiry = new Date((options.now ?? new Date()).getTime() + options.expiresIn * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
  const stringToSign = [
    options.permissions, // signedPermissions
    '', // signedStart
    expiry, // signedExpiry
    `/blob/${account.name}/${options.container}/${options.name}`, // canonicalizedResource
    '', // signedIdentifier
    '', // signedIP
    '', // signedProtocol
    API_VERSION, // signedVersion
    'b', // signedResource
    '', // signedSnapshotTime
    '', // signedEncryptionScope
    '', // rscc
    '', // rscd
    '', // rsce
    '', // rscl
    '', // rsct
  ].join('\n')
  const query = new URLSearchParams({
    sv: API_VERSION,
    sr: 'b',
    sp: options.permissions,
    se: expiry,
    sig: hmac(account.key, stringToSign),
  })
  return `${options.url.origin}${options.url.pathname}?${query}`
}
