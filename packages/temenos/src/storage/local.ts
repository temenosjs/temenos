import { createHmac, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { BadRequestException } from '../errors'
import type { StorageProvider } from '../plugins/contracts'

/** Where the local provider's files are served from. */
export const STORAGE_ROUTE = '/_storage'

const KEY = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_.-]*|\.[a-z0-9]+)*$/i

/** Throws a 400 unless `key` is a safe relative path: no `..`, no leading `/`, no odd characters. */
export function assertKey(key: string): void {
  if (
    !key ||
    key.length > 512 ||
    !KEY.test(key) ||
    key.split('/').some((p) => p === '..' || p === '.')
  ) {
    throw invalidKey()
  }
}

const invalidKey = () =>
  new BadRequestException(
    "This is not a valid storage key: the local provider accepts letters, digits, '-', '_' and '.' in parts joined by '/'",
    { code: 'INVALID_STORAGE_KEY' },
  )

interface Meta {
  contentType: string
  private: boolean
}

/** The default provider: files on local disk, private ones served through signed links. */
export class LocalStorage implements StorageProvider {
  readonly dir: string
  readonly #secret: () => string

  constructor(dir: string, secret: () => string) {
    this.dir = resolve(dir)
    this.#secret = secret
  }

  #path(key: string, area: 'files' | 'meta'): string {
    assertKey(key)
    const base = join(this.dir, area)
    const path = resolve(base, area === 'meta' ? `${key}.json` : key)
    if (!path.startsWith(base + sep)) throw invalidKey()
    return path
  }

  #sign(key: string, expires: number): string {
    return createHmac('sha256', this.#secret()).update(`GET:${key}:${expires}`).digest('hex')
  }

  async meta(key: string): Promise<Meta | null> {
    try {
      return JSON.parse(await readFile(this.#path(key, 'meta'), 'utf8')) as Meta
    } catch {
      return null
    }
  }

  /** Whether a signed link's `expires` and `sig` are right for `key` and not past. */
  verify(key: string, expires: string | null, sig: string | null): 'ok' | 'expired' | 'invalid' {
    const at = Number(expires)
    if (!sig || !expires || !Number.isInteger(at)) return 'invalid'
    const expected = Buffer.from(this.#sign(key, at))
    const given = Buffer.from(sig)
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'invalid'
    return at * 1000 < Date.now() ? 'expired' : 'ok'
  }

  async put(
    file: Blob | Uint8Array,
    options: { key?: string; folder?: string; private?: boolean; contentType?: string } = {},
  ): Promise<{ key: string }> {
    const key = options.key ?? `${options.folder ? `${options.folder}/` : ''}${crypto.randomUUID()}`
    const path = this.#path(key, 'files')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : file)
    const meta: Meta = {
      contentType:
        options.contentType ||
        (file instanceof Blob ? file.type : '') ||
        'application/octet-stream',
      private: options.private ?? true,
    }
    const metaPath = this.#path(key, 'meta')
    await mkdir(dirname(metaPath), { recursive: true })
    await writeFile(metaPath, JSON.stringify(meta))
    return { key }
  }

  async get(key: string): Promise<Blob | null> {
    try {
      const bytes = await readFile(this.#path(key, 'files'))
      const meta = await this.meta(key)
      return new Blob([bytes], meta ? { type: meta.contentType } : {})
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.#path(key, 'files'), { force: true })
    await rm(this.#path(key, 'meta'), { force: true })
  }

  /** A link to the file, relative to the app: signed and expiring when private, plain when public. */
  async signedUrl(key: string, options: { expiresIn?: number } = {}): Promise<string> {
    const meta = await this.meta(key)
    const path = `${STORAGE_ROUTE}/${key.split('/').map(encodeURIComponent).join('/')}`
    if (meta && !meta.private) return path
    const expires = Math.floor(Date.now() / 1000) + (options.expiresIn ?? 900)
    return `${path}?expires=${expires}&sig=${this.#sign(key, expires)}`
  }
}
