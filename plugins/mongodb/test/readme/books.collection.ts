import { db } from './db'

// #region collections
// src/database/collections.ts
export interface Book {
  _id: string // the ISBN
  title: string
  available: boolean
}
export interface Loan {
  memberId: string
  bookId: string
}

export const books = db.collection<Book>('books')
export const loans = db.collection<Loan>('loans')
// #endregion collections
