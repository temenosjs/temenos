import { definePlugin, Storage, t } from 'temenos'
import { keyProblem } from './key'
import { type Account, API_VERSION, encodePath, sasUrl, sharedKey } from './sign'

/** Thrown when Azure Blob Storage refuses a request. `retryable` is true for 408, 429 and 5xx. */
export class AzureBlobError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    /** Azure's error code, such as `ContainerNotFound` or `AuthenticationFailed`. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'AzureBlobError'
  }
}

async function fail(response: Response, what: string): Promise<never> {
  const text = await response.text().catch(() => '')
  const code = response.headers.get('x-ms-error-code') ?? text.match(/<Code>([^<]+)<\/Code>/)?.[1]
  const message = text.match(/<Message>([^<]*)/)?.[1]?.split('\n')[0]
  const status = response.status
  throw new AzureBlobError(
    `Azure Blob Storage answered ${status}${code ? ` (${code})` : ''} to ${what}${message ? `: ${message}` : ''}`,
    status,
    status === 408 || status === 429 || status >= 500,
    code ?? undefined,
  )
}

/**
 * Stores files in an Azure Blob Storage container through its REST API (no SDK), signing requests
 * with the storage account's key (Shared Key). Credentials come from `AZURE_STORAGE_ACCOUNT` and
 * `AZURE_STORAGE_KEY` (the base64 key from the portal).
 *
 * `storage.signedUrl()` and `storage.presignUpload()` make service SAS links. A client that uploads
 * to a `presignUpload` URL must `PUT` the file with the header `x-ms-blob-type: BlockBlob`.
 *
 * `endpoint` replaces `https://<account>.blob.core.windows.net`: use it for the emulator Azurite
 * (`http://127.0.0.1:10000/devstoreaccount1`), where the account is part of the path. The container
 * must already exist.
 *
 * @example
 * // src/app.ts
 * import { azureBlob } from '@temenosjs/azure-blob'
 *
 * export const app = createApp().use(azureBlob({ container: 'library-files' })).use(loanModule)
 */
export const azureBlob = definePlugin({
  name: 'azure-blob',
  temenos: '^1',
  provides: Storage,
  options: t.Object({
    container: t.String({ minLength: 3, pattern: '^[a-z0-9]([a-z0-9]|-(?=[a-z0-9]))*$' }),
    endpoint: t.Optional(t.String()),
  }),
  env: {
    AZURE_STORAGE_ACCOUNT: t.String({ minLength: 3 }),
    AZURE_STORAGE_KEY: t.String({ minLength: 8, secret: true }),
  },
  setup: ({ provide, options, env }) => {
    const account: Account = { name: env.AZURE_STORAGE_ACCOUNT, key: env.AZURE_STORAGE_KEY }
    const base = (options.endpoint ?? `https://${account.name}.blob.core.windows.net`).replace(
      /\/$/,
      '',
    )
    const containerPath = new URL(`${base}/${options.container}/`).pathname
    /**
     * The URL of one blob in the configured container. A name that could not stay inside the
     * container is refused, and the finished URL is checked to hold exactly the path that was built.
     */
    const blobUrl = (name: string) => {
      const problem = keyProblem(name)
      if (problem) throw new AzureBlobError(`Not a valid blob name: ${problem}`, 400, false)
      const path = encodePath(name)
      const url = new URL(`${base}/${options.container}/${path}`)
      if (url.pathname !== `${containerPath}${path}`) {
        throw new AzureBlobError('Not a valid blob name: it does not stay a plain path', 400, false)
      }
      return url
    }

    /** Signs and sends one request. */
    const send = (
      method: string,
      url: URL,
      {
        body,
        contentType,
        extra,
      }: { body?: Blob | Uint8Array; contentType?: string; extra?: Record<string, string> } = {},
    ) => {
      const headers: Record<string, string> = {
        'x-ms-date': new Date().toUTCString(),
        'x-ms-version': API_VERSION,
        ...extra,
        ...(contentType && { 'content-type': contentType }),
      }
      const length = body ? (body instanceof Blob ? body.size : body.byteLength) : 0
      headers.authorization = sharedKey(account, { method, url, headers, contentLength: length })
      return fetch(url, { method, headers, ...(body && { body }) })
    }

    provide(Storage, {
      async put(file, { key, folder, contentType } = {}) {
        const name = key ?? `${folder ? `${folder}/` : ''}${crypto.randomUUID()}`
        const type =
          contentType || (file instanceof Blob ? file.type : '') || 'application/octet-stream'
        const response = await send('PUT', blobUrl(name), {
          body: file,
          contentType: type,
          extra: { 'x-ms-blob-type': 'BlockBlob' },
        })
        if (!response.ok) await fail(response, 'an upload')
        return { key: name }
      },
      async get(key) {
        const response = await send('GET', blobUrl(key))
        if (response.status === 404) return null
        if (!response.ok) await fail(response, 'a download')
        const type = response.headers.get('content-type')
        return new Blob([await response.arrayBuffer()], type ? { type } : {})
      },
      async delete(key) {
        const response = await send('DELETE', blobUrl(key))
        if (!response.ok && response.status !== 404) await fail(response, 'a delete')
      },
      async signedUrl(key, { expiresIn = 900 } = {}) {
        return sasUrl(account, {
          url: blobUrl(key),
          container: options.container,
          name: key,
          permissions: 'r',
          expiresIn,
        })
      },
      async presignUpload(key, { expiresIn = 900 } = {}) {
        return {
          url: sasUrl(account, {
            url: blobUrl(key),
            container: options.container,
            name: key,
            permissions: 'cw',
            expiresIn,
          }),
        }
      },
    })
  },
})
