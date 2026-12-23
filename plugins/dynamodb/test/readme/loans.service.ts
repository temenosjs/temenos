import { PutCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { emit, errors, event, routes, t, transaction } from 'temenos'
import { conditionFailed } from '../../src'
import { db } from './db'

export const LoanOpened = event('loan.opened', t.Object({ loanId: t.String() }))
export const LoanError = errors({ NOT_AVAILABLE: [409, 'This book is already on loan'] })

// #region service
// src/modules/loans/loans.service.ts
export const loanService = {
  async borrow(memberId: string, bookId: string) {
    const loan = { id: crypto.randomUUID(), memberId, bookId }
    try {
      await transaction(async () => {
        await db.send(
          new UpdateCommand({
            TableName: 'books',
            Key: { id: bookId },
            UpdateExpression: 'set available = :no',
            ConditionExpression: 'available = :yes',
            ExpressionAttributeValues: { ':yes': true, ':no': false },
          }),
        )
        await db.send(new PutCommand({ TableName: 'loans', Item: loan }))
        emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      }) // both writes are sent here
    } catch (error) {
      if (conditionFailed(error)) throw LoanError.NOT_AVAILABLE() // nothing was written
      throw error
    }
    return { id: loan.id }
  },
}
// #endregion service

// #region add
export const bookService = {
  async add(book: { id: string; title: string }) {
    await db.send(
      new PutCommand({
        TableName: 'books',
        Item: { ...book, available: true },
        ConditionExpression: 'attribute_not_exists(id)', // there already: 409 DUPLICATE
      }),
    )
    return { id: book.id }
  },
}
// #endregion add

export const reserve = (bookId: string) =>
  transaction(async () => {
    // #region check
    // in transaction(): no such book, no writes, and the client gets 409 REFERENCE_ERROR
    const book = { TableName: 'books', Key: { id: bookId } }
    const exists = { ConditionCheck: { ...book, ConditionExpression: 'attribute_exists(id)' } }
    await db.send(new TransactWriteCommand({ TransactItems: [exists] }))
    // #endregion check
    await db.send(new PutCommand({ TableName: 'loans', Item: { id: crypto.randomUUID(), bookId } }))
  })

export const loanRoutes = routes('/loans', { errors: LoanError })
  .post('/', ({ body, user }) => loanService.borrow(user.id, body.bookId), {
    body: t.Object({ bookId: t.String() }),
  })
  .post('/books', ({ body }) => bookService.add(body), {
    body: t.Object({ id: t.String(), title: t.String() }),
  })
  .post('/reserve', ({ body }) => reserve(body.bookId), {
    body: t.Object({ bookId: t.String() }),
  })
