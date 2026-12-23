import type { DatabaseViolation } from 'temenos'
import type { WriteItem } from './buffer'

interface Reason {
  Code?: string
}
const nameOf = (error: unknown) => (error as { name?: unknown } | undefined)?.name
const reasonsOf = (error: unknown): Reason[] =>
  nameOf(error) === 'TransactionCanceledException'
    ? ((error as { CancellationReasons?: Reason[] }).CancellationReasons ?? [])
    : []

const FAILED = 'ConditionalCheckFailed'

/**
 * `true` when a write did not happen because its `ConditionExpression` was not met, whether it was sent
 * alone or as part of `transaction()`. Catch it around `transaction()`: that is where the writes are sent.
 *
 * @example
 * try {
 *   await transaction(() => loanWrites(bookId))
 * } catch (error) {
 *   if (conditionFailed(error)) throw LoanError.NOT_AVAILABLE()
 *   throw error
 * }
 */
export function conditionFailed(error: unknown): boolean {
  return (
    nameOf(error) === 'ConditionalCheckFailedException' ||
    reasonsOf(error).some((reason) => reason.Code === FAILED)
  )
}

/** Reasons that pass by themselves. */
const BUSY = new Set(['TransactionConflict', 'ThrottlingError', 'ProvisionedThroughputExceeded'])

/** `true` when a transaction was refused only because its items were in use, or came too fast. */
export function onlyBusy(error: unknown): boolean {
  const codes = reasonsOf(error)
    .map((reason) => reason.Code)
    .filter((code) => code && code !== 'None')
  return codes.length > 0 && codes.every((code) => BUSY.has(code as string))
}

/** What the failed condition of an error was for. DynamoDB does not say, so the plugin notes it. */
const noted = new WeakMap<object, DatabaseViolation>()

/** Notes which of `writes` (in the order they were sent) failed its condition. */
export function noteCondition(error: unknown, writes: readonly (WriteItem | undefined)[]): void {
  if (!conditionFailed(error)) return
  const reasons = reasonsOf(error)
  const failed = writes.filter((_, i) => reasons.length === 0 || reasons[i]?.Code === FAILED)
  for (const write of failed) {
    const condition = write?.Put?.ConditionExpression ?? write?.ConditionCheck?.ConditionExpression
    // a new item that must not be there yet, and a check that another one is
    if (write?.Put && /attribute_not_exists/i.test(condition ?? ''))
      noted.set(error as object, { kind: 'unique' })
    else if (write?.ConditionCheck && /attribute_exists/i.test(condition ?? ''))
      noted.set(error as object, { kind: 'foreign-key' })
    else {
      // another condition means what the app says it means
      noted.delete(error as object)
      return
    }
  }
}

/** The `classify` of the Database contract: a duplicate or a missing reference, told from the condition. */
export function dynamodbClassifier(error: unknown): DatabaseViolation | undefined {
  return typeof error === 'object' && error !== null ? noted.get(error) : undefined
}

const SLOW = new Set([
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
  'TransactionInProgressException',
])

/**
 * The `timeout` of the Database contract (ADR-132): `'connection'` when DynamoDB did not answer in
 * time, `'statement'` when it asked to slow down or the items stayed in use.
 */
export function dynamodbTimeout(error: unknown): 'statement' | 'connection' | undefined {
  const name = nameOf(error)
  if (name === 'TimeoutError') return 'connection'
  return (typeof name === 'string' && SLOW.has(name)) || onlyBusy(error) ? 'statement' : undefined
}
