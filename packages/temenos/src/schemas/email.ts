import { FormatRegistry } from 'elysia/type-system'
import { ensureFormat, type StringOptions } from './internal'
import { t } from './t'

const FORMAT = 'temenos-email'

/**
 * An email address: trimmed and lowercased, at most 254 characters. Marked `pii` so logs redact it
 * (pass `{ pii: false }` to turn that off).
 *
 * @example
 * import { t } from 'temenos'
 * import { Email } from 'temenos/schemas'
 *
 * const MemberInput = t.Object({ email: Email() })
 */
export function Email(options: StringOptions = {}) {
  ensureFormat(FORMAT, (value) => {
    const trimmed = value.trim()
    return trimmed.length <= 254 && (FormatRegistry.Get('email')?.(trimmed) ?? false)
  })
  return t
    .Transform(t.String({ format: FORMAT, pii: true, ...options }))
    .Decode((value) => value.trim().toLowerCase())
    .Encode((value) => value)
}
