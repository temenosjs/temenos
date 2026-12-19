import type { AnyElysia } from 'elysia'
import { generateRequestId } from '../context'
import { type Duration, toMilliseconds } from '../duration'
import { TemenosConfigError } from '../errors/config-error'
import type { SagaRecord } from '../plugins/contracts'
import { runBound } from '../plugins/run-bound'
import type { SagaApi } from '../sagas/index'
import { sagaDefinitions } from '../sagas/index'
import { FINISHED, SAGAS, type StepFault, stepFaults, storeOf } from '../sagas/runner'
import { type TestApp, type TestUser, testAppInternals, toUser } from './test-app'

export type { StepFault }

/** Options of `runSaga()`. */
export interface RunSagaOptions {
  /** The saga run's id. Default: a new one. */
  id?: string
  /** Who starts the saga (its steps run as this user). */
  user?: TestUser
  /**
   * Failures to inject, by step name: `'error'` (every try throws, then the saga is undone),
   * `'error-once'` (the first try throws, the retry works), `'fail'` (the step fails at once and the
   * saga is undone), `'undo-error'` (the step's undo throws, the saga stops as `failed`).
   */
  faults?: Readonly<Record<string, StepFault>>
  /** How long to wait for the saga to finish. Default `'10s'`. */
  timeout?: Duration
  /** Called while the saga runs, to move other parts of a system on: `() => system.settle()`. */
  settle?: () => Promise<void>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Starts a saga in a test app and waits until it has finished (`done`, `compensated` or `failed`),
 * then returns its record: status, results, error and history. Retries wait milliseconds instead
 * of seconds, and `faults` makes chosen steps fail, to test the undo path.
 *
 * @example
 * import { runSaga, testApp } from 'temenos/testing'
 *
 * const t = testApp(app)
 * const run = await runSaga(t, BorrowSaga, { memberId: 'm1', bookId: 'b1' }, {
 *   faults: { 'charge-deposit': 'fail' },
 * })
 * expect(run.status).toBe('compensated')
 * expect(run.log.map((l) => `${l.step} ${l.outcome}`)).toContain('reserve-copy undone')
 */
export async function runSaga<Input>(
  t: TestApp<AnyElysia>,
  saga: Pick<SagaApi<Input, never>, 'start'>,
  input: Input,
  options: RunSagaOptions = {},
): Promise<SagaRecord> {
  const internals = testAppInternals(t)
  if (!internals) {
    throw new TemenosConfigError(
      'runSaga(t, ...): t must be a testApp() or a service of testSystem().',
    )
  }
  const definition = sagaDefinitions.get(saga)
  if (!definition) {
    throw new TemenosConfigError('runSaga(t, saga, ...): saga must be made with defineSaga().')
  }
  for (const step of Object.keys(options.faults ?? {})) {
    if (!definition.steps.some((s) => s.name === step)) {
      throw new TemenosConfigError(
        `runSaga(${definition.name}): no step is named '${step}'. Steps: ${definition.steps.map((s) => s.name).join(', ')}.`,
      )
    }
  }
  const limit = toMilliseconds(options.timeout ?? '10s', 'runSaga timeout')
  const { registry } = internals
  await t.ready()

  const timings = { backoffBaseMs: SAGAS.backoffBaseMs, backoffCapMs: SAGAS.backoffCapMs }
  SAGAS.backoffBaseMs = Math.min(SAGAS.backoffBaseMs, 5)
  SAGAS.backoffCapMs = Math.min(SAGAS.backoffCapMs, 20)
  const faults = new Map(Object.entries(options.faults ?? {}))
  if (faults.size > 0) stepFaults.set(definition, faults)
  try {
    const id = await runBound(
      registry,
      {
        requestId: generateRequestId(),
        user: options.user === undefined ? null : toUser(options.user),
      },
      () => saga.start(input, options.id === undefined ? {} : { id: options.id }),
    )
    const until = Date.now() + limit
    let record: SagaRecord | undefined
    for (;;) {
      await options.settle?.()
      record = await storeOf(registry).store.get(id)
      if (record && FINISHED.includes(record.status)) return record
      if (Date.now() > until) break
      await sleep(5)
    }
    const step = record ? (record.stepName ?? definition.steps[record.step]?.name) : undefined
    throw new Error(
      `runSaga(${definition.name}): not finished after ${limit} ms; it is ${record?.status ?? 'missing'}${step ? ` at step '${step}'` : ''}${record?.status === 'waiting' ? ' (its event never came: is the service that sends it running, and did you pass settle?)' : ''}.`,
    )
  } finally {
    if (stepFaults.get(definition) === faults) stepFaults.delete(definition)
    Object.assign(SAGAS, timings)
  }
}
