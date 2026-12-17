import type { SagaRecord } from 'temenos'

const DATES = ['deadline', 'wakeAt', 'createdAt', 'updatedAt'] as const

/** A saga record as the JSON its table keeps whole (the other columns are for finding rows). */
export const encodeSaga = (record: SagaRecord): string => JSON.stringify(record)

/** Back from the stored JSON (a string, or an object when the driver parses JSON itself). */
export function decodeSaga(data: unknown): SagaRecord {
  const raw = (typeof data === 'string' ? JSON.parse(data) : data) as Record<string, unknown>
  const record: Record<string, unknown> = { ...raw }
  for (const key of DATES) {
    const value = raw[key]
    record[key] = value === null || value === undefined ? null : new Date(value as string)
  }
  return record as unknown as SagaRecord
}

/** Statuses of a saga that has finished: never due again. */
export const FINISHED = ['done', 'compensated', 'failed'] as const
