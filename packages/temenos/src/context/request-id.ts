const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const VALID = /^[A-Za-z0-9._:-]{1,128}$/

let prefix: string | undefined
let counter = 0

/**
 * A short, unique, URL-safe request id. Cheaper than `crypto.randomUUID()`, which was the one
 * measurable per-request cost in the AsyncLocalStorage spike (ADR-006).
 */
export function generateRequestId(): string {
  if (prefix === undefined) {
    const bytes = crypto.getRandomValues(new Uint8Array(6))
    prefix = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')
  }
  counter += 1
  return prefix + counter.toString(36)
}

/** Reuses an incoming `x-request-id` when it is safe to log and echo, otherwise generates one. */
export function resolveRequestId(incoming: string | null | undefined): string {
  return incoming && VALID.test(incoming) ? incoming : generateRequestId()
}
