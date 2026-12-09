import type { TSchema } from './internal'
import { t } from './t'

/**
 * Validates with `schema`, then maps the value with `fn`. Use it for field-level changes such as
 * removing dashes from an ISBN. The mapped value is what the handler receives; responses are sent
 * as they are.
 *
 * @example
 * import { t } from 'temenos'
 * import { transform } from 'temenos/schemas'
 *
 * const Isbn = transform(t.String(), (value) => value.replaceAll('-', ''))
 */
export function transform<const Schema extends TSchema, Output>(
  schema: Schema,
  fn: (value: Schema['static']) => Output,
) {
  return t
    .Transform(schema)
    .Decode((value): Output => fn(value as Schema['static']))
    .Encode((value) => value as never) // reason: output is sent as is; there is no inverse of `fn`
}
