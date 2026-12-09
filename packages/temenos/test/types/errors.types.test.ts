import { expect, it } from 'bun:test'
import { ConflictException, errors, HttpException, HttpStatus } from '../../src/index'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

const LoanError = errors({
  ALREADY_BORROWED: [
    409,
    'This book is already on loan',
    { constraint: 'one_active_loan_per_book' },
  ],
  NOT_YOURS: [403, 'Not your loan'],
})

it('keeps code and status as literals', () => {
  const e = LoanError.ALREADY_BORROWED()
  ok<Eq<typeof e.code, 'ALREADY_BORROWED'>>()
  ok<Eq<typeof e.status, 409>>()
  ok<Eq<typeof LoanError.NOT_YOURS.status, 403>>()
  ok<Eq<keyof typeof LoanError, 'ALREADY_BORROWED' | 'NOT_YOURS'>>()
  expect(e.code).toBe('ALREADY_BORROWED')
})

it('rejects unknown codes and bad arguments', () => {
  // type-level only: never called
  const misuse = () => {
    // @ts-expect-error no such code
    LoanError.MISSING
    // @ts-expect-error code cannot be overridden on a declared error
    LoanError.NOT_YOURS('x', { code: 'OTHER' })
    // @ts-expect-error message must be a string
    new ConflictException(409)
    // @ts-expect-error status is required
    new HttpException('x')
  }
  expect(typeof misuse).toBe('function')
  const status: HttpStatus = HttpStatus.CONFLICT
  expect(status).toBe(409)
})
