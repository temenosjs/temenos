import { type CountryCode, parsePhoneNumberFromString } from 'libphonenumber-js/min'
import { ensureFormat, type StringOptions } from './internal'
import { t } from './t'

export interface PhoneOptions {
  /**
   * ISO country (`'IN'`, `'US'`, ...) used to read numbers written without a country code.
   * Without it only international numbers (`+44 ...`) are accepted.
   */
  country?: CountryCode
}

/**
 * A phone number, validated for its country and normalized to E.164 (`'098765 43210'` with
 * `country: 'IN'` becomes `'+919876543210'`). Marked `pii` so logs redact it.
 *
 * @example
 * import { t } from 'temenos'
 * import { Phone } from 'temenos/schemas'
 *
 * const MemberInput = t.Object({ phone: Phone({ country: 'IN' }) })
 */
export function Phone(options: PhoneOptions & StringOptions = {}) {
  const { country, ...schemaOptions } = options
  const format = `temenos-phone-${country ?? 'intl'}`
  ensureFormat(
    format,
    (value) => parsePhoneNumberFromString(value.trim(), country)?.isValid() ?? false,
  )
  return t
    .Transform(t.String({ format, pii: true, ...schemaOptions }))
    .Decode((value) => parsePhoneNumberFromString(value.trim(), country)?.number ?? value)
    .Encode((value) => value)
}
