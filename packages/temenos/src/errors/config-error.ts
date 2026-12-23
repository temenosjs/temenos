/**
 * Thrown when the app developer misuses Temenos JS (not when a request is bad). The message always
 * says what to do next.
 */
export class TemenosConfigError extends Error {
  override readonly name = 'TemenosConfigError'
}
