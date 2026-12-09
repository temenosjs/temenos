import { errors } from '../../../src'

export const LoanError = errors({
  ALREADY_BORROWED: [409, 'This book is already on loan'],
  LIMIT_REACHED: [409, 'The loan limit is reached'],
})
