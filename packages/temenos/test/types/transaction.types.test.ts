import { expect, it } from 'bun:test'
import {
  Database,
  type DatabaseProvider,
  type DatabaseViolation,
  transaction,
} from '../../src/index'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type IsAny<T> = 0 extends 1 & T ? true : false
const ok = <T extends true>(_?: T) => {}

it('returns what the callback returns, never any', () => {
  const usage = async () => {
    const loan = await transaction(async () => ({ id: 1, bookId: 7 }))
    ok<Eq<typeof loan, { id: number; bookId: number }>>()
    ok<Eq<IsAny<typeof loan>, false>>()

    const sync = await transaction(() => 'done' as const)
    ok<Eq<typeof sync, 'done'>>()

    const nothing = await transaction(async () => {})
    ok<Eq<typeof nothing, void>>()

    const nested = await transaction(() => transaction(async () => 3))
    ok<Eq<typeof nested, number>>()

    // @ts-expect-error the callback takes no transaction argument: use the wrapped db
    await transaction(async (tx: unknown) => tx)
  }
  expect(usage).toBeFunction()
})

it('a Database provider opens a transaction, or a savepoint inside `outer`', () => {
  const provider: DatabaseProvider = {
    client: {},
    transaction: (fn, outer) => fn(outer ?? {}),
    ping: async () => {},
  }
  expect(Database.name).toBe('Database')
  expect(provider.client).toEqual({})
})

it('a Database provider may classify constraint violations', () => {
  const provider: DatabaseProvider = {
    client: {},
    transaction: (fn) => fn({}),
    ping: async () => {},
    classify: (error) =>
      error instanceof Error
        ? { kind: 'unique', constraint: 'members_email_key', fields: ['email'] }
        : undefined,
  }
  // @ts-expect-error only the four kinds Temenos maps
  const wrong: DatabaseViolation = { kind: 'deadlock' }
  expect(provider.classify?.(new Error('x'))?.kind).toBe('unique')
  expect(wrong).toBeDefined()
})
