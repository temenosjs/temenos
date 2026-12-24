import { definePlugin, Storage, t } from 'temenos'
import {
  metadataTokens,
  parseServiceAccount,
  type ServiceAccount,
  serviceAccountTokens,
  type TokenSource,
} from './auth'
import { keyProblem } from './key'
import { signedUrl } from './sign'

/** Thrown when Google Cloud Storage refuses a request. `retryable` is true for 408, 429 and 5xx. */
export class GcsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'GcsError'
  }
}

const DEFAULT_ENDPOINT = 'https://storage.googleapis.com'

async function fail(response: Response, what: string): Promise<never> {
  const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } }
  const status = response.status
  throw new GcsError(
    `Google Cloud Storage answered ${status} to ${what}: ${body.error?.message ?? response.statusText}`,
    status,
    status === 408 || status === 429 || status >= 500,
  )
}

/**
 * Stores files in a Google Cloud Storage bucket through its JSON API (no SDK).
 *
 * **Credentials:** `GCS_CREDENTIALS` is the contents of a service account key file (JSON). Without it
 * the plugin asks the metadata server of Google Cloud (Cloud Run, GKE, Compute Engine) for a token,
 * so reading and writing work with the workload's own account; **signed links need the key**, because
 * only the key can sign them, so `signedUrl()` and `presignUpload()` throw without it.
 *
 * With a custom `endpoint` (an emulator) no credentials are needed and nothing is signed with them.
 *
 * `publicRead` gives files stored with `private: false` the `publicRead` ACL; leave it off on a bucket
 * with uniform bucket-level access, which refuses ACLs (make the bucket itself public instead).
 *
 * @example
 * // src/app.ts
 * import { gcs } from '@temenosjs/gcs'
 *
 * export const app = createApp().use(gcs({ bucket: 'library-files' })).use(loanModule)
 */
export const gcs = definePlugin({
  name: 'gcs',
  temenos: '^1',
  provides: Storage,
  options: t.Object({
    bucket: t.String({ minLength: 1 }),
    publicRead: t.Boolean({ default: false }),
    /** Replaces `https://storage.googleapis.com` (an emulator, or a proxy). */
    endpoint: t.String({ default: DEFAULT_ENDPOINT }),
  }),
  env: { GCS_CREDENTIALS: t.Optional(t.String({ minLength: 2, secret: true })) },
  setup: ({ provide, options, env }) => {
    const endpoint = options.endpoint.replace(/\/$/, '')
    const emulator = endpoint !== DEFAULT_ENDPOINT
    const account: ServiceAccount | undefined = env.GCS_CREDENTIALS
      ? parseServiceAccount(env.GCS_CREDENTIALS)
      : undefined
    const tokens: TokenSource | undefined = account
      ? serviceAccountTokens(account)
      : emulator
        ? undefined
        : metadataTokens()

    const headers = async (extra: Record<string, string> = {}) => ({
      ...extra,
      ...(tokens && { authorization: `Bearer ${await tokens()}` }),
    })
    /** Returns `key`, or throws when it could not stay one object inside the bucket. */
    const checked = (key: string) => {
      const problem = keyProblem(key)
      if (problem) throw new GcsError(`Not a valid object name: ${problem}`, 400, false)
      return key
    }
    const object = (key: string) =>
      `${endpoint}/storage/v1/b/${encodeURIComponent(options.bucket)}/o/${encodeURIComponent(checked(key))}`
    const needKey = (what: string) => {
      if (!account) {
        throw new GcsError(
          `${what} needs GCS_CREDENTIALS (a service account key): only a key can sign a link`,
          400,
          false,
        )
      }
      return account
    }

    provide(Storage, {
      async put(file, { key, folder, private: isPrivate = true, contentType } = {}) {
        const name = checked(key ?? `${folder ? `${folder}/` : ''}${crypto.randomUUID()}`)
        const type =
          contentType || (file instanceof Blob ? file.type : '') || 'application/octet-stream'
        const query = new URLSearchParams({ uploadType: 'media', name })
        if (!isPrivate && options.publicRead) query.set('predefinedAcl', 'publicRead')
        const response = await fetch(
          `${endpoint}/upload/storage/v1/b/${encodeURIComponent(options.bucket)}/o?${query}`,
          { method: 'POST', headers: await headers({ 'content-type': type }), body: file },
        )
        if (!response.ok) await fail(response, 'an upload')
        return { key: name }
      },
      async get(key) {
        const response = await fetch(`${object(key)}?alt=media`, { headers: await headers() })
        if (response.status === 404) return null
        if (!response.ok) await fail(response, 'a download')
        const type = response.headers.get('content-type')
        return new Blob([await response.arrayBuffer()], type ? { type } : {})
      },
      async delete(key) {
        const response = await fetch(object(key), { method: 'DELETE', headers: await headers() })
        if (!response.ok && response.status !== 404) await fail(response, 'a delete')
      },
      async signedUrl(key, { expiresIn = 900 } = {}) {
        checked(key)
        return signedUrl(needKey('storage.signedUrl()'), {
          method: 'GET',
          endpoint,
          bucket: options.bucket,
          key,
          expiresIn,
        })
      },
      async presignUpload(key, { expiresIn = 900 } = {}) {
        checked(key)
        return {
          url: await signedUrl(needKey('storage.presignUpload()'), {
            method: 'PUT',
            endpoint,
            bucket: options.bucket,
            key,
            expiresIn,
          }),
        }
      },
    })
  },
})
