import { TemenosConfigError } from './errors/config-error'

/** A size: a number of bytes, or a string like `'512b'`, `'64kb'`, `'1mb'`, `'1.5gb'`. */
export type Size = number | `${number}${'b' | 'kb' | 'mb' | 'gb'}`

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }

/** Bytes in `value`. A bare number means bytes. Throws `TemenosConfigError` for anything else. */
export function toBytes(value: Size, what = 'size'): number {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 1) {
      throw new TemenosConfigError(
        `The ${what} must be a whole number of bytes, 1 or more, got ${value}.`,
      )
    }
    return value
  }
  const match = typeof value === 'string' ? /^(\d+(?:\.\d+)?)(b|kb|mb|gb)$/i.exec(value) : null
  if (!match) {
    throw new TemenosConfigError(
      `The ${what} '${String(value)}' is not a size. Use a number of bytes or a string like '512kb', '1mb' or '1gb'.`,
    )
  }
  const bytes = Math.floor(Number(match[1]) * (UNITS[(match[2] as string).toLowerCase()] as number))
  if (bytes < 1)
    throw new TemenosConfigError(`The ${what} '${value}' is too small: it must be at least 1 byte.`)
  return bytes
}

/** `1048576` → `'1 MB'`, for messages. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${+(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${+(bytes / 1024 ** 2).toFixed(2)} MB`
  if (bytes >= 1024) return `${+(bytes / 1024).toFixed(2)} KB`
  return `${bytes} bytes`
}
