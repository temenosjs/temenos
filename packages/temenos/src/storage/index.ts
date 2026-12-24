import { getAppConfig } from '../app/config'
import { onCommit, withContextOverride } from '../context'
import { openBytes, sealBytes } from '../crypto/bytes'
import { type Duration, toSeconds } from '../duration'
import {
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '../errors'
import { TemenosConfigError } from '../errors/config-error'
import { Database, type FilesStore, Storage, type StorageProvider } from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry } from '../plugins/registry'
import { formatBytes, type Size, toBytes } from '../size'
import { assertStorageKey } from './key'
import { LocalStorage } from './local'
import { compatible, extensionFor, isAllowed, normalizeType, sniff } from './sniff'
import { stripMetadata } from './strip'

const localByRegistry = new WeakMap<Registry, LocalStorage>()
let devSecret: string | undefined

/** The secret signed links are made with: `STORAGE_SECRET`, else `ENCRYPTION_KEY`, else (not in production) a random one. */
function signingSecret(): string {
  const configured = process.env.STORAGE_SECRET || process.env.ENCRYPTION_KEY
  if (configured) return configured
  if (process.env.NODE_ENV === 'production') {
    throw new TemenosConfigError(
      'The local storage provider signs private links with a secret: set STORAGE_SECRET (any long random string) or use a storage plugin such as @temenosjs/s3.',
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
      `storage.${method}() was called outside a request or job, so there is no app to find the Storage provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext(app, fn).`,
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
  /** What the file belongs to, recorded in the `files` table: `{ type: 'member', id }`. */
  owner?: { type: string; id: string }
  /**
   * Store the bytes encrypted (AES-256-GCM, `ENCRYPTION_KEY`), for personal documents. Always
   * private, and read back only through `storage.get()`: `signedUrl()` refuses such files because
   * the provider holds ciphertext.
   */
  pii?: boolean
  /** Remove EXIF, GPS and other metadata from JPEG, PNG and WebP before storing (not re-encoded). */
  stripMetadata?: boolean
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

const ENCRYPTED_TYPE = 'application/x-temenos-encrypted'

function registryFor(method: string): Registry {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `storage.${method}() was called outside a request or job, so there is no app to find the Storage provider in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext(app, fn).`,
    )
  }
  return registry
}

const filesOf = (registry: Registry): FilesStore | undefined =>
  getProvider(registry, Database)?.files

/**
 * Runs a files-table write on its own connection even inside the caller's `transaction()`, so a
 * rollback cannot erase the record of a file that was already stored. In `testApp`'s rollback mode
 * the test's own transaction is kept, so the test still leaves nothing behind.
 */
function outsideTransaction<T>(registry: Registry, fn: () => Promise<T>): Promise<T> {
  return registry.testTransaction ? fn() : withContextOverride({ tx: null }, fn)
}

async function keepKeys(registry: Registry, files: FilesStore, keys: string[]): Promise<void> {
  await outsideTransaction(registry, () => files.confirm(keys))
}

async function runScan(
  registry: Registry,
  scan: (file: Blob, info: { contentType: string; size: number }) => unknown,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  let verdict: unknown
  try {
    verdict = await scan(new Blob([bytes as unknown as ArrayBuffer], { type: contentType }), {
      contentType,
      size: bytes.length,
    })
  } catch (error) {
    registry.logger.warn('a file was rejected by the scan hook', { err: error })
    throw new UnprocessableEntityException('This file was rejected', { code: 'FILE_REJECTED' })
  }
  if (verdict === false) {
    registry.logger.warn('a file was rejected by the scan hook')
    throw new UnprocessableEntityException('This file was rejected', { code: 'FILE_REJECTED' })
  }
}

/** Providers sign whole seconds: a number is passed as given, a string is rounded up. */
const wholeSeconds = (value: Duration, what: string) =>
  typeof value === 'number' ? value : Math.ceil(toSeconds(value, what))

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
    const registry = registryFor('put')
    const provider = providerFor('put')
    const checked = await inspect(file, options)
    const { contentType } = checked
    let bytes = checked.bytes
    if (options.stripMetadata) bytes = stripMetadata(bytes, contentType)

    const scan = getAppConfig(registry.app).storage.scan
    if (scan) await runScan(registry, scan, bytes, contentType)

    const pii = options.pii ?? false
    const extension = pii ? 'enc' : extensionFor(contentType)
    const key = `${options.folder ? `${options.folder}/` : ''}${crypto.randomUUID()}${extension ? `.${extension}` : ''}`
    const stored = pii ? sealBytes(bytes, contentType) : bytes
    const files = filesOf(registry)
    // a pending row first, outside the caller's transaction: if the transaction rolls back, the row
    // is what lets the cleanup find the file
    if (files) {
      await outsideTransaction(registry, () =>
        files.record({
          key,
          size: bytes.length,
          contentType,
          private: pii || (options.private ?? true),
          pii,
          owner: options.owner ?? null,
        }),
      )
    }
    await provider.put(
      new Blob([stored as unknown as ArrayBuffer], {
        type: pii ? ENCRYPTED_TYPE : contentType,
      }),
      {
        key,
        ...(options.folder && { folder: options.folder }),
        private: pii || (options.private ?? true),
        contentType: pii ? ENCRYPTED_TYPE : contentType,
      },
    )
    // kept once the enclosing transaction commits; outside one, `storage.keep(key)` keeps it
    if (files) onCommit(() => keepKeys(registry, files, [key]))
    return { key, size: bytes.length, contentType }
  },

  /**
   * Keeps a file the cleanup would otherwise remove as unclaimed. Files stored inside
   * `transaction()` are kept automatically when it commits; call this for files stored outside one,
   * once the thing they belong to is saved.
   */
  async keep(key: string): Promise<void> {
    assertStorageKey(key)
    const registry = registryFor('keep')
    const files = filesOf(registry)
    if (files) await keepKeys(registry, files, [key])
  },

  /**
   * The stored file (decrypted when it was stored with `pii`), or `null` when there is none. A key
   * that cannot name a file (a `..` part, a leading `/`, a backslash, a control character) is a 400
   * (`INVALID_STORAGE_KEY`) here and in `delete`, `signedUrl` and `keep`, with every provider.
   */
  async get(key: string): Promise<Blob | null> {
    assertStorageKey(key)
    const blob = await providerFor('get').get(key)
    if (!blob || blob.type !== ENCRYPTED_TYPE) return blob
    const { data, type } = openBytes(new Uint8Array(await blob.arrayBuffer()))
    return new Blob([data as unknown as ArrayBuffer], { type })
  },

  /** Deletes a file and its `files` row. Deleting one that is already gone is not an error. */
  async delete(key: string): Promise<void> {
    assertStorageKey(key)
    const registry = registryFor('delete')
    await providerFor('delete').delete(key)
    const files = filesOf(registry)
    if (files) await outsideTransaction(registry, () => files.remove(key))
  },

  /**
   * A link to the file that works for the next `expiresIn` (a `Duration`: seconds or `'15m'`; default
   * 900 seconds), also for public files.
   */
  async signedUrl(key: string, options?: { expiresIn?: Duration }): Promise<string> {
    assertStorageKey(key)
    if (key.endsWith('.enc')) {
      throw new TemenosConfigError(
        `storage.signedUrl('${key}'): this file was stored with pii: true, so the provider holds ciphertext and a link would serve unreadable bytes. Send it from your own route with storage.get().`,
      )
    }
    return providerFor('signedUrl').signedUrl(
      key,
      options?.expiresIn === undefined
        ? undefined
        : { expiresIn: wholeSeconds(options.expiresIn, 'storage signedUrl expiresIn') },
    )
  },

  /**
   * For big files: returns a random `key` and a `url` the client uploads to directly (an HTTP `PUT`
   * with the same `Content-Type`), so the bytes never pass through your server. Then your confirm
   * route checks the file with `storage.get(key)`. Only providers that support it (S3) have this.
   */
  async presignUpload(
    options: { folder?: string; contentType?: string; maxSize?: Size; expiresIn?: Duration } = {},
  ): Promise<{ key: string; url: string; fields?: Record<string, string> }> {
    checkFolder(options.folder)
    const provider = providerFor('presignUpload')
    if (!provider.presignUpload) {
      throw new TemenosConfigError(
        'storage.presignUpload() needs a storage provider that supports direct uploads, such as @temenosjs/s3. The local provider does not: upload through a route with storage.put().',
      )
    }
    const extension = options.contentType ? extensionFor(options.contentType) : undefined
    const key = `${options.folder ? `${options.folder}/` : ''}${crypto.randomUUID()}${extension ? `.${extension}` : ''}`
    const signed = await provider.presignUpload(key, {
      ...(options.expiresIn !== undefined && {
        expiresIn: wholeSeconds(options.expiresIn, 'storage presignUpload expiresIn'),
      }),
      ...(options.contentType && { contentType: options.contentType }),
      ...(options.maxSize !== undefined && {
        maxSize: toBytes(options.maxSize, 'storage maxSize'),
      }),
    })
    return { key, ...signed }
  },
}
