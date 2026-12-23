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

/** The part of a request id that a saga step's work runs under: `saga:<id>:<step>`. */
const SAGA_STEP = /(?:^|\.)saga:/

/**
 * `true` for a request id that names a saga step. A saga takes the events emitted under such an id
 * as the answer to that step, so only the system's own calls may carry one.
 */
export function namesSagaStep(id: string | null | undefined): boolean {
  return !!id && SAGA_STEP.test(id)
}

/**
 * Reuses an incoming `x-request-id` when it is safe to log and echo, otherwise generates one. An id
 * that names a saga step is kept only from another service of the system (`internal`): from anyone
 * else it would let them answer that step.
 */
export function resolveRequestId(incoming: string | null | undefined, internal = false): string {
  if (!incoming || !VALID.test(incoming)) return generateRequestId()
  if (!internal && namesSagaStep(incoming)) return generateRequestId()
  return incoming
}
