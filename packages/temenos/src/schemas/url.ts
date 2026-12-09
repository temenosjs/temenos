import { ensureFormat, type StringOptions } from './internal'
import { t } from './t'

const FORMAT = 'temenos-url'

function isWebUrl(value: string): boolean {
  const trimmed = value.trim()
  if (!URL.canParse(trimmed)) return false
  const { protocol } = new URL(trimmed)
  return protocol === 'http:' || protocol === 'https:'
}

/**
 * A web address, trimmed. Only `http:` and `https:` are accepted, so a stored link can never be a
 * `javascript:` URL.
 *
 * @example
 * import { t } from 'temenos'
 * import { Url } from 'temenos/schemas'
 *
 * const LibraryInput = t.Object({ website: Url() })
 */
export function Url(options: StringOptions = {}) {
  ensureFormat(FORMAT, isWebUrl)
  return t
    .Transform(t.String({ format: FORMAT, ...options }))
    .Decode((value) => value.trim())
    .Encode((value) => value)
}
