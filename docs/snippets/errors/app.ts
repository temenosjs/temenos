import { createApp, errors, NotFoundException } from 'temenos'

// #region errors
export const LoanError = errors({
  ALREADY_BORROWED: [409, 'This book is already on loan'],
  LIMIT_REACHED: [409, 'You can borrow at most 3 books'],
})
// #endregion errors

// #region routes
export const app = createApp()
  .get('/members/:id', ({ params }) => {
    throw new NotFoundException(`Member ${params.id} not found`)
  })
  .post('/loans', () => {
    throw LoanError.LIMIT_REACHED('Too many books', { details: { max: 3 } })
  })
// #endregion routes
