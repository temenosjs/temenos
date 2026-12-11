import { PayloadTooLargeException, UnsupportedMediaTypeException } from '../errors'
import { TemenosConfigError } from '../errors/config-error'
import { Storage, type StorageProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry } from '../plugins/registry'
import { formatBytes, type Size, toBytes } from '../size'
import { LocalStorage } from './local'
import { compatible, extensionFor, isAllowed, normalizeType, sniff } from './sniff'

const localByRegistry = new WeakMap<Registry, LocalStorage>()
let devSecret: string | undefined

/** The secret signed links are made with: `STORAGE_SECRET`, else `ENCRYPTION_KEY`, else (not in production) a random one. */
function signingSecret(): string {
  const configured = process.env.STORAGE_SECRET || process.env.ENCRYPTION_KEY
  if (configured) return configured
  if (process.env.NODE_ENV === 'production') {
    throw new TemenosConfigError(
      'The local storage provider signs private links with a secret: set STORAGE_SECRET (any long random string) or use a storage plugin such as @temenos/s3.',
    )
  }
  devSecret ??= crypto.randomUUID() // links stop working when the process restarts: fine in development
  return devSecret
}

/** The local provider of an app that has no storage plugin (files in `STORAGE_DIR`, default `./storage`). */
export function localStorageOf(registry: Registry): LocalStorage {
  let local = localByRegistry.get(registry)
  if (!local) {
    local = new LocalStorage(process.env.STORAGE_DIR || './storage', signingSecret)
    localByRegistry.set(registry, local)
  }
  return local
}

/** True when the app serves files itself: it has no storage plugin (or one that is the local one). */
export const usesLocalStorage = (registry: Registry): boolean => !getProvider(registry, Storage)

function providerFor(method: string): StorageProvider {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `storage.${method}() was called outside a request or job, so there is no app to find the Storage provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext().`,
    )
  }
  const provider = getProvider(registry, Storage)
  if (!provider) return localStorageOf(registry)
  if (typeof (provider as unknown as Record<string, unknown>)[method] !== 'function') {
    const owner = registry.providers.get(Storage.name)?.plugin
    throw new TemenosConfigError(
      `The Storage provider '${owner}' does not implement storage.${method}(). Use a provider that does, or avoid that method.`,
    )
  }
  return provider
}

/** What `storage.put` accepts. */
export interface PutOptions {
  /** A folder inside the storage, such as `'covers'`. Lower-case words joined by `-`, `_` or `/`. */
  folder?: string
  /** `true` (the default): reachable only through a signed, expiring link. `false`: a public link. */
  private?: boolean
  /**
   * The media types this upload may be, such as `['application/pdf', 'image/*']`. The bytes are read
   * to find the real type, so a renamed file does not pass. Anything else is a 415.
   */
  allow?: readonly string[]
  /** The largest file accepted, such as `'5mb'`. Larger is a 413. */
  maxSize?: Size
}

/** What `storage.put` returns. */
export interface StoredObject {
  /** Random, and the only handle to the file: keep it (a `files` row, a column). */
  key: string
  size: number
  /** The type found from the bytes (or a more specific one the client declared that fits them). */
  contentType: string
}

const FOLDER = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/

function checkFolder(folder: string | undefined): void {
  if (folder !== undefined && !FOLDER.test(folder)) {
    throw new TemenosConfigError(
      `storage: the folder '${folder}' must be lower-case words joined by '-', '_' or '/', such as 'covers' or 'members/avatars'.`,
    )
  }
}

/** Reads the bytes to find the type and enforces `allow` and `maxSize`. Throws 413 or 415. */
async function inspect(
  file: Blob | Uint8Array,
  options: PutOptions,
): Promise<{ bytes: Uint8Array; size: number; contentType: string }> {
  const size = file instanceof Blob ? file.size : file.byteLength
  if (options.maxSize !== undefined) {
    const limit = toBytes(options.maxSize, 'storage maxSize')
    if (size > limit) {
      throw new PayloadTooLargeException(
        `The file is too large (the limit is ${formatBytes(limit)})`,
        {
          details: { limit, size },
        },
      )
    }
  }
  const head =
    file instanceof Blob
      ? new Uint8Array(await file.slice(0, 4096).arrayBuffer())
      : file.subarray(0, 4096)
  const declared = file instanceof Blob && file.type ? normalizeType(file.type) : ''
  const detected = sniff(head)

  if (detected && declared && !compatible(detected, declared)) {
    throw new UnsupportedMediaTypeException(
      `The file says it is ${declared} but its content is ${detected}`,
      { details: { declared, detected } },
    )
  }
  // a declared type that fits the bytes can be more specific (docx for a zip, csv for text)
  const contentType =
    (detected && declared ? declared : (detected ?? declared)) || 'application/octet-stream'
  if (options.allow) {
    if (!detected || !isAllowed(contentType, options.allow)) {
      throw new UnsupportedMediaTypeException(
        `This kind of file is not accepted${detected ? ` (${contentType})` : ' (its type could not be determined)'}`,
        { details: { allowed: [...options.allow], detected: detected ?? null } },
      )
    }
  }
  const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : file
  return { bytes, size, contentType }
}

/**
 * Stores files through the installed `Storage` provider (S3-compatible), or on local disk when
 * there is none. Keys are random; files are private unless you say otherwise.
 *
 * @example
 * import { storage } from 'temenos'
 *
 * const { key } = await storage.put(body.file, { folder: 'covers', allow: ['image/*'], maxSize: '5mb' })
 * const link = await storage.signedUrl(key, { expiresIn: 600 })
 */
export const storage = {
  /**
   * Checks the file's real type and size, then stores it under a new random key. A wrong type is a
   * 415 (`UNSUPPORTED_MEDIA_TYPE`) and a too-large file a 413 (`PAYLOAD_TOO_LARGE`).
   */
  async put(file: Blob | Uint8Array, options: PutOptions = {}): Promise<StoredObject> {
    checkFolder(options.folder)
    const provider = providerFor('put')
    const { bytes, size, contentType } = await inspect(file, options)
    const extension = extensionFor(contentType)
    const key = `${options.folder ? `${options.folder}/` : ''}${crypto.randomUUID()}${extension ? `.${extension}` : ''}`
    await provider.put(new Blob([bytes as unknown as ArrayBuffer], { type: contentType }), {
      key,
      ...(options.folder && { folder: options.folder }),
      private: options.private ?? true,
      contentType,
    })
    return { key, size, contentType }
  },

  /** The stored file, or `null` when there is none. */
  get: (key: string): Promise<Blob | null> =>
    Promise.resolve().then(() => providerFor('get').get(key)),

  /** Deletes a file. Deleting one that is already gone is not an error. */
  delete: (key: string): Promise<void> =>
    Promise.resolve().then(() => providerFor('delete').delete(key)),

  /** A link to the file that works for the next `expiresIn` seconds (default 900), also for public files. */
  signedUrl: (key: string, options?: { expiresIn?: number }): Promise<string> =>
    Promise.resolve().then(() => providerFor('signedUrl').signedUrl(key, options)),

  /**
   * For big files: returns a random `key` and a `url` the client uploads to directly (an HTTP `PUT`
   * with the same `Content-Type`), so the bytes never pass through your server. Then your confirm
   * route checks the file with `storage.get(key)`. Only providers that support it (S3) have this.
   */
  async presignUpload(
    options: { folder?: string; contentType?: string; maxSize?: Size; expiresIn?: number } = {},
  ): Promise<{ key: string; url: string; fields?: Record<string, string> }> {
    checkFolder(options.folder)
    const provider = providerFor('presignUpload')
    if (!provider.presignUpload) {
      throw new TemenosConfigError(
        'storage.presignUpload() needs a storage provider that supports direct uploads, such as @temenos/s3. The local provider does not: upload through a route with storage.put().',
      )
    }
    const extension = options.contentType ? extensionFor(options.contentType) : undefined
    const key = `${options.folder ? `${options.folder}/` : ''}${crypto.randomUUID()}${extension ? `.${extension}` : ''}`
    const signed = await provider.presignUpload(key, {
      ...(options.expiresIn !== undefined && { expiresIn: options.expiresIn }),
      ...(options.contentType && { contentType: options.contentType }),
      ...(options.maxSize !== undefined && {
        maxSize: toBytes(options.maxSize, 'storage maxSize'),
      }),
    })
    return { key, ...signed }
  },
}
