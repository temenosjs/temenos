/** How long a token request may take, like a send. */
const TIMEOUT_MS = 10_000

/** The parts of a service account key file (the JSON downloaded from Google Cloud) that are used. */
export interface ServiceAccount {
  client_email: string
  private_key: string
  token_uri?: string
  project_id?: string
}

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token'
const METADATA_TOKEN =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'

const encoder = new TextEncoder()
const base64url = (bytes: Uint8Array | string) =>
  Buffer.from(typeof bytes === 'string' ? encoder.encode(bytes) : bytes).toString('base64url')

/** Parses `FCM_CREDENTIALS` (the key file's JSON) and says what is wrong with it. */
export function parseServiceAccount(json: string): ServiceAccount {
  let parsed: Partial<ServiceAccount>
  try {
    parsed = JSON.parse(json) as Partial<ServiceAccount>
  } catch {
    throw new Error(
      'FCM_CREDENTIALS is not JSON: set it to the contents of the service account key file',
    )
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(
      'FCM_CREDENTIALS is missing client_email or private_key: use a service account key file (JSON)',
    )
  }
  return parsed as ServiceAccount
}

const keys = new WeakMap<ServiceAccount, Promise<CryptoKey>>()

/** The account's private key as a signing key (PKCS#8 PEM → RSASSA-PKCS1-v1_5 with SHA-256). */
function signingKey(account: ServiceAccount): Promise<CryptoKey> {
  let key = keys.get(account)
  if (!key) {
    const der = Buffer.from(
      account.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, ''),
      'base64',
    )
    key = crypto.subtle.importKey(
      'pkcs8',
      der,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    keys.set(account, key)
  }
  return key
}

/** RSA-SHA256 over `message`, with the account's key. */
async function rsaSign(account: ServiceAccount, message: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      await signingKey(account),
      encoder.encode(message),
    ),
  )
}

/** Where an access token comes from: the service account key, or the Google Cloud metadata server. */
export type TokenSource = () => Promise<string>

/** Keeps a token until a minute before it expires. */
function cached(fetchToken: () => Promise<{ token: string; expiresIn: number }>): TokenSource {
  let current: { token: string; until: number } | undefined
  let pending: Promise<string> | undefined
  return async () => {
    if (current && current.until > Date.now()) return current.token
    pending ??= fetchToken()
      .then(({ token, expiresIn }) => {
        current = { token, until: Date.now() + Math.max(0, expiresIn - 60) * 1000 }
        return token
      })
      .finally(() => {
        pending = undefined
      })
    return pending
  }
}

/** A token from a signed JWT assertion (`urn:ietf:params:oauth:grant-type:jwt-bearer`). */
export function serviceAccountTokens(account: ServiceAccount): TokenSource {
  return cached(async () => {
    const uri = account.token_uri ?? DEFAULT_TOKEN_URI
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: account.client_email, scope: SCOPE, aud: uri, iat: now, exp: now + 3600 }
    const input = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`
    const assertion = `${input}.${base64url(await rsaSign(account, input))}`
    const response = await fetch(uri, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    })
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string
      expires_in?: number
      error_description?: string
    }
    if (!response.ok || !body.access_token) {
      throw new Error(
        `Google refused the service account (${response.status}): ${body.error_description ?? response.statusText}`,
      )
    }
    return { token: body.access_token, expiresIn: body.expires_in ?? 3600 }
  })
}

/** A token from the metadata server of Google Cloud (Cloud Run, GKE, Compute Engine). */
export function metadataTokens(url = METADATA_TOKEN): TokenSource {
  return cached(async () => {
    const response = await fetch(url, {
      headers: { 'metadata-flavor': 'Google' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string
      expires_in?: number
    }
    if (!response.ok || !body.access_token) {
      throw new Error(
        `no FCM_CREDENTIALS and the metadata server gave no token (${response.status}): set FCM_CREDENTIALS, or run on Google Cloud with a service account`,
      )
    }
    return { token: body.access_token, expiresIn: body.expires_in ?? 3600 }
  })
}
